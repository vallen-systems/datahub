package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/concurrent"
)

var (
	_ backend.QueryDataHandler      = (*DataSource)(nil)
	_ backend.CheckHealthHandler    = (*DataSource)(nil)
	_ backend.CallResourceHandler   = (*DataSource)(nil)
	_ instancemgmt.InstanceDisposer = (*DataSource)(nil)
)

// Version of the server API this plugin speaks.
const apiBase = "/v1"

// Caps on bytes we'll buffer from the server before failing.
// Query frames can be large (heatmaps, long ranges). Resource payloads are JSON pages and tables whose worst case,
// from the server's name and text caps, stays under 2 MiB; a server test pins that bound.
const (
	maxQueryResponseBytes    = 64 * 1024 * 1024
	maxResourceResponseBytes = 2 * 1024 * 1024
)

// readBounded reads at most `limit` bytes from r and errors if the body would have been larger.
// io.LimitReader alone would silently truncate, surfacing as a confusing decode error downstream.
func readBounded(r io.Reader, limit int64) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		return nil, fmt.Errorf("response body exceeds %d bytes", limit)
	}
	return body, nil
}

type DataSource struct {
	baseURL    string
	httpClient *http.Client
}

func NewDataSource(ctx context.Context, settings backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	opts, err := settings.HTTPClientOptions(ctx)
	if err != nil {
		return nil, fmt.Errorf("http client options: %w", err)
	}
	if token := settings.DecryptedSecureJSONData["token"]; token != "" {
		if opts.Header == nil {
			opts.Header = http.Header{}
		}
		opts.Header.Set("Authorization", "Bearer "+token)
	}

	client, err := httpclient.New(opts)
	if err != nil {
		return nil, fmt.Errorf("new http client: %w", err)
	}
	// The token is set on every hop, cross-host too.
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return backend.DownstreamErrorf("refusing redirect: fix the data source URL")
	}

	return &DataSource{
		baseURL:    settings.URL,
		httpClient: client,
	}, nil
}

func (d *DataSource) Dispose() {
	d.httpClient.CloseIdleConnections()
}

func (d *DataSource) CheckHealth(ctx context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	unhealthy := func(msg string) (*backend.CheckHealthResult, error) {
		return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: msg}, nil
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.baseURL+apiBase+"/databases?limit=1", nil)
	if err != nil {
		return unhealthy(err.Error())
	}
	resp, err := d.httpClient.Do(req)
	if err != nil {
		return unhealthy(err.Error())
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := readBounded(resp.Body, maxResourceResponseBytes)
		return unhealthy(upstreamError(resp.Status, body))
	}
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "Connected"}, nil
}

// Open to everyone who may query the data source; every other path needs org Admin.
var publicResources = []struct{ method, pattern string }{
	{http.MethodGet, "databases"},
	{http.MethodGet, "databases/*/tables"},
	{http.MethodGet, "databases/*/tables/*"},
	{http.MethodGet, "databases/*/tables/*/tags/*/values"},
}

// One path segment. Path arrives decoded, so this also refuses "..", "?", "#", "%", NUL and "".
var segment = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// CallResource forwards a resource path under apiBase as the server path, so the token's permissions decide what passes.
// The public resources are open to every caller; anything else needs org Admin. Either way, the path must be plain segments.
// The patterns match whole segments only: "*" never spans a "/".
func (d *DataSource) CallResource(ctx context.Context, req *backend.CallResourceRequest, sender backend.CallResourceResponseSender) error {
	if !isPublic(req.Method, req.Path) {
		// Before the path check, so a non-admin can't probe which paths exist.
		if !isOrgAdmin(req.PluginContext.User) {
			return sendProblem(sender, http.StatusForbidden, "Requires the Grafana org Admin role")
		}
		if !hasPlainSegments(req.Path) {
			return sendProblem(sender, http.StatusBadRequest, "Invalid resource path")
		}
	}
	return d.forward(ctx, req, apiBase+"/"+req.Path, sender)
}

func isPublic(method, p string) bool {
	if !hasPlainSegments(p) {
		return false
	}
	for _, r := range publicResources {
		if ok, _ := path.Match(r.pattern, p); ok && r.method == method {
			return true
		}
	}
	return false
}

func hasPlainSegments(p string) bool {
	for _, s := range strings.Split(p, "/") {
		if !segment.MatchString(s) {
			return false
		}
	}
	return true
}

func isOrgAdmin(u *backend.User) bool {
	return u != nil && u.Role == "Admin"
}

// sendProblem answers like the server does, so the frontend reads one error shape.
func sendProblem(sender backend.CallResourceResponseSender, status int, detail string) error {
	body, err := json.Marshal(map[string]any{
		"status":  status,
		"title":   http.StatusText(status),
		"detail":  detail,
		"message": detail,
	})
	if err != nil {
		return err
	}
	return sender.Send(&backend.CallResourceResponse{
		Status:  status,
		Headers: map[string][]string{"Content-Type": {"application/problem+json"}},
		Body:    body,
	})
}

// forward relays req to path on the server: method, query string and body. Reuses the query httpClient, so the token rides along.
// Never logs the body: a token create response carries the secret.
func (d *DataSource) forward(ctx context.Context, req *backend.CallResourceRequest, path string, sender backend.CallResourceResponseSender) error {
	url := d.baseURL + path
	if i := strings.IndexByte(req.URL, '?'); i >= 0 {
		url += req.URL[i:]
	}
	httpReq, err := http.NewRequestWithContext(ctx, req.Method, url, bytes.NewReader(req.Body))
	if err != nil {
		return err
	}
	if len(req.Body) > 0 {
		httpReq.Header.Set("Content-Type", "application/json")
	}
	resp, err := d.httpClient.Do(httpReq)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := readBounded(resp.Body, maxResourceResponseBytes)
	if err != nil {
		return err
	}
	headers := map[string][]string{}
	for _, h := range []string{"Content-Type", "Cache-Control"} {
		if v := resp.Header.Values(h); len(v) > 0 {
			headers[h] = v
		}
	}
	return sender.Send(&backend.CallResourceResponse{
		Status:  resp.StatusCode,
		Headers: headers,
		Body:    body,
	})
}

// Bounds the targets within one panel.
// Distinct from httpMaxConnsPerHost in provisioning, which bounds everything in flight across panels.
const maxConcurrentQueries = 3

func (d *DataSource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	// Set by alert and recording rules and the rule editor's preview. Read from the raw map:
	// concurrent.Query's headers filter it out.
	fromAlert := req.Headers["FromAlert"] == "true"
	return concurrent.QueryData(ctx, req, func(ctx context.Context, q concurrent.Query) backend.DataResponse {
		return d.query(ctx, q, fromAlert)
	}, maxConcurrentQueries)
}

func (d *DataSource) query(ctx context.Context, q concurrent.Query, fromAlert bool) backend.DataResponse {
	body, err := buildQueryBody(q.DataQuery, fromAlert)
	if err != nil {
		return backend.ErrDataResponse(backend.StatusBadRequest, fmt.Sprintf("build query body: %v", err))
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, d.baseURL+apiBase+"/grafana/query", bytes.NewReader(body))
	if err != nil {
		return backend.ErrDataResponse(backend.StatusInternal, err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")

	start := time.Now()
	httpResp, err := d.httpClient.Do(httpReq)
	if err != nil {
		src := backend.ErrorSourcePlugin
		if backend.IsDownstreamHTTPError(err) {
			src = backend.ErrorSourceDownstream
		}
		return backend.ErrDataResponseWithSource(backend.StatusInternal, src, err.Error())
	}
	defer func() { _ = httpResp.Body.Close() }()

	respBody, err := readBounded(httpResp.Body, maxQueryResponseBytes)
	if err != nil {
		return backend.ErrDataResponseWithSource(backend.StatusInternal, backend.ErrorSourceDownstream, err.Error())
	}
	roundTrip := time.Since(start)
	if httpResp.StatusCode < 200 || httpResp.StatusCode >= 300 {
		// The SDK reads all but a handful of statuses as downstream.
		// A 400 is our exception: it means we built a spec the server rejected.
		src := backend.ErrorSourceFromHTTPStatus(httpResp.StatusCode)
		if httpResp.StatusCode == http.StatusBadRequest {
			src = backend.ErrorSourcePlugin
		}
		return backend.ErrDataResponseWithSource(backend.Status(httpResp.StatusCode), src, "upstream "+upstreamError(httpResp.Status, respBody))
	}

	var frames data.Frames
	if err := json.Unmarshal(respBody, &frames); err != nil {
		return backend.ErrDataResponseWithSource(backend.StatusInternal, backend.ErrorSourceDownstream, fmt.Sprintf("decode frames: %v", err))
	}
	if len(frames) == 0 {
		return backend.ErrDataResponseWithSource(backend.StatusInternal, backend.ErrorSourceDownstream, "decode frames: no frame")
	}
	for _, frame := range frames {
		frame.RefID = q.DataQuery.RefID
	}
	if frames[0].Meta == nil {
		frames[0].Meta = &data.FrameMeta{}
	}
	// Query Inspector → Query shows the exact spec we sent, once per query.
	frames[0].Meta.ExecutedQueryString = string(body)
	frames[0].Meta.Stats = append(frames[0].Meta.Stats,
		data.QueryStat{FieldConfig: data.FieldConfig{DisplayName: "Server round-trip time", Unit: "ms"}, Value: roundTrip.Seconds() * 1000},
		data.QueryStat{FieldConfig: data.FieldConfig{DisplayName: "Response size", Unit: "decbytes"}, Value: float64(len(respBody))},
	)
	// Query Inspector → Stats lists every query's stats in one list.
	for i := range frames[0].Meta.Stats {
		frames[0].Meta.Stats[i].DisplayName = q.DataQuery.RefID + ": " + frames[0].Meta.Stats[i].DisplayName
	}
	return backend.DataResponse{Frames: frames}
}

// upstreamError renders a non-2xx response as one message: the status, then the RFC 9457 detail (or title) and each offending field.
// Falls back to the raw body when it is not a problem document.
func upstreamError(status string, body []byte) string {
	var problem struct {
		Title  string
		Detail string
		Errors []struct{ Field, Detail string }
	}
	msg := string(body)
	if err := json.Unmarshal(body, &problem); err == nil {
		if problem.Detail != "" {
			msg = problem.Detail
		} else if problem.Title != "" {
			msg = problem.Title
		}
		for _, e := range problem.Errors {
			msg += fmt.Sprintf("; %s: %s", e.Field, e.Detail)
		}
	}
	if msg == "" {
		return status
	}
	return fmt.Sprintf("%s: %s", status, msg)
}

// buildQueryBody wraps the panel's spec and view in the envelope the server reads. An alert
// evaluation drops the view: alerting reads the raw frame whatever the panel draws.
func buildQueryBody(q backend.DataQuery, fromAlert bool) ([]byte, error) {
	var target struct {
		Spec json.RawMessage `json:"spec"`
		View json.RawMessage `json:"view"`
	}
	if len(q.JSON) > 0 {
		if err := json.Unmarshal(q.JSON, &target); err != nil {
			return nil, err
		}
	}
	if !present(target.Spec) {
		return nil, fmt.Errorf("no spec: this query predates the current query model; re-author it in the editor")
	}
	body := map[string]any{
		"spec": target.Spec,
		"range": map[string]any{
			"from": q.TimeRange.From,
			"to":   q.TimeRange.To,
		},
		// Grafana's own floor: an API or alert caller may send no interval.
		"intervalMs": max(q.Interval.Milliseconds(), 1),
	}
	if present(target.View) && !fromAlert {
		body["view"] = target.View
	}
	return json.Marshal(body)
}

// present reports whether a raw field carries a value: absent and JSON null both mean none.
func present(m json.RawMessage) bool { return len(m) > 0 && string(m) != "null" }
