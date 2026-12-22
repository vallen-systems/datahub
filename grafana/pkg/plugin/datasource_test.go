package plugin

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/concurrent"
)

// recordingSender captures CallResource responses for assertion.
type recordingSender struct {
	resp *backend.CallResourceResponse
}

func (r *recordingSender) Send(resp *backend.CallResourceResponse) error {
	r.resp = resp
	return nil
}

func newTestDataSource(t *testing.T, baseURL string) *DataSource {
	t.Helper()
	inst, err := NewDataSource(context.Background(), backend.DataSourceInstanceSettings{
		URL:                     baseURL,
		DecryptedSecureJSONData: map[string]string{"token": "secret-token"},
	})
	if err != nil {
		t.Fatalf("NewDataSource: %v", err)
	}
	ds, ok := inst.(*DataSource)
	if !ok {
		t.Fatalf("NewDataSource returned %T", inst)
	}
	return ds
}

func TestCheckHealth(t *testing.T) {
	for _, tc := range []struct {
		name, body  string
		status      int
		wantStatus  backend.HealthStatus
		wantMessage string
	}{
		{"databases", `[{"name":"a","createdAt":"2025-01-01T00:00:00Z"}]`, 200, backend.HealthStatusOk, "Connected"},
		{"unauthorized", `{"status":401,"title":"Unauthorized","detail":"Invalid token"}`, 401, backend.HealthStatusError, "Invalid token"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/databases" || r.URL.RawQuery != "limit=1" {
					t.Errorf("path = %q, query = %q", r.URL.Path, r.URL.RawQuery)
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer upstream.Close()

			res, err := newTestDataSource(t, upstream.URL).CheckHealth(context.Background(), &backend.CheckHealthRequest{})
			if err != nil {
				t.Fatal(err)
			}
			if res.Status != tc.wantStatus || !strings.Contains(res.Message, tc.wantMessage) {
				t.Errorf("got %v %q, want %v containing %q", res.Status, res.Message, tc.wantStatus, tc.wantMessage)
			}
		})
	}
}

func TestCallResource(t *testing.T) {
	type call struct{ method, path, query, body, auth, contentType string }
	var got *call
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got = &call{r.Method, r.URL.Path, r.URL.RawQuery, string(body), r.Header.Get("Authorization"), r.Header.Get("Content-Type")}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, `[]`)
	}))
	defer upstream.Close()

	viewer := &backend.User{Login: "v", Role: "Viewer"}
	admin := &backend.User{Login: "a", Role: "Admin"}
	ds := newTestDataSource(t, upstream.URL)
	for _, tc := range []struct {
		name         string
		user         *backend.User
		method, path string
		query, body  string
		want         int
		// nil: nothing may reach the server.
		forwarded *call
	}{
		{"viewer lists databases", viewer, "GET", "databases", "", "", 200,
			&call{method: "GET", path: "/v1/databases", auth: "Bearer secret-token"}},
		{"viewer lists tables", viewer, "GET", "databases/a/tables", "", "", 200,
			&call{method: "GET", path: "/v1/databases/a/tables", auth: "Bearer secret-token"}},
		{"viewer lists tag values", viewer, "GET", "databases/a/tables/t/tags/c/values", "limit=500", "", 200,
			&call{method: "GET", path: "/v1/databases/a/tables/t/tags/c/values", query: "limit=500", auth: "Bearer secret-token"}},
		{"viewer gets", viewer, "GET", "tokens", "", "", 403, nil},
		{"viewer posts to a public path", viewer, "POST", "databases", "", "", 403, nil},
		{"viewer deletes a database", viewer, "DELETE", "databases/a", "", "", 403, nil},
		{"viewer queries raw", viewer, "GET", "grafana/query", "", "", 403, nil},
		{"viewer heads a public path", viewer, "HEAD", "databases/a/tables", "", "", 403, nil},
		{"viewer gets a table", viewer, "GET", "databases/a/tables/t", "", "", 200,
			&call{method: "GET", path: "/v1/databases/a/tables/t", auth: "Bearer secret-token"}},
		{"viewer deletes a table", viewer, "DELETE", "databases/a/tables/t", "", "", 403, nil},
		{"viewer goes too deep", viewer, "GET", "databases/a/tables/t/data", "", "", 403, nil},
		{"viewer reads all tags", viewer, "GET", "databases/a/tables/t/tags", "", "", 403, nil},
		{"viewer goes too shallow", viewer, "GET", "databases/a", "", "", 403, nil},
		{"viewer dot-dot as a name", viewer, "GET", "databases/../tables", "", "", 403, nil},
		{"viewer empty name", viewer, "GET", "databases//tables", "", "", 403, nil},
		{"viewer traverses from a public path", viewer, "GET", "databases/a/tables/../../../tokens", "", "", 403, nil},
		{"lowercase admin gets", &backend.User{Login: "l", Role: "admin"}, "GET", "tokens", "", "", 403, nil},
		{"no user", nil, "GET", "tokens", "", "", 403, nil},
		{"admin gets", admin, "GET", "tokens", "database=a", "", 200,
			&call{method: "GET", path: "/v1/tokens", query: "database=a", auth: "Bearer secret-token"}},
		{"admin posts", admin, "POST", "tokens", "", `{"name":"t"}`, 200,
			&call{method: "POST", path: "/v1/tokens", body: `{"name":"t"}`, auth: "Bearer secret-token", contentType: "application/json"}},
		{"admin deletes", admin, "DELETE", "tokens/edge-01", "", "", 200,
			&call{method: "DELETE", path: "/v1/tokens/edge-01", auth: "Bearer secret-token"}},
		{"admin dot-dot", admin, "GET", "..", "", "", 400, nil},
		{"admin trailing dot-dot", admin, "GET", "tokens/..", "", "", 400, nil},
		{"admin traverses from a public path", admin, "GET", "databases/a/tables/../../../tokens", "", "", 400, nil},
		{"admin empty segment", admin, "GET", "a//b", "", "", 400, nil},
		{"admin decoded ?", admin, "GET", "tokens/a?b", "", "", 400, nil},
		{"admin empty path", admin, "GET", "", "", "", 400, nil},
		{"admin NUL", admin, "GET", "tokens/x\x00", "", "", 400, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got = nil
			url := tc.path
			if tc.query != "" {
				url += "?" + tc.query
			}
			req := &backend.CallResourceRequest{Method: tc.method, Path: tc.path, URL: url, Body: []byte(tc.body)}
			req.PluginContext.User = tc.user
			sender := &recordingSender{}
			if err := ds.CallResource(context.Background(), req, sender); err != nil {
				t.Fatalf("CallResource: %v", err)
			}
			if sender.resp.Status != tc.want {
				t.Errorf("status = %d, want %d", sender.resp.Status, tc.want)
			}
			if tc.forwarded == nil {
				if got != nil {
					t.Errorf("forwarded %+v, want nothing", *got)
				}
				if ct := sender.resp.Headers["Content-Type"]; len(ct) != 1 || ct[0] != "application/problem+json" {
					t.Errorf("Content-Type = %v, want problem+json", ct)
				}
				return
			}
			if got == nil || *got != *tc.forwarded {
				t.Errorf("forwarded %+v, want %+v", got, *tc.forwarded)
			}
			if string(sender.resp.Body) != `[]` {
				t.Errorf("body = %q, want the upstream's", sender.resp.Body)
			}
			if v := sender.resp.Headers["Cache-Control"]; len(v) != 1 || v[0] != "no-store" {
				t.Errorf("Cache-Control = %v, want [no-store]", v)
			}
		})
	}
}

func TestCallResource_ProxiesUpstreamErrorStatus(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusBadGateway)
	}))
	defer upstream.Close()

	ds := newTestDataSource(t, upstream.URL)
	sender := &recordingSender{}
	if err := ds.CallResource(context.Background(), &backend.CallResourceRequest{
		Method: http.MethodGet,
		Path:   "databases",
		URL:    "databases",
	}, sender); err != nil {
		t.Fatalf("CallResource: %v", err)
	}
	if sender.resp.Status != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", sender.resp.Status)
	}
}

func TestCallResource_RefusesRedirect(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("redirect target called with Authorization %q", r.Header.Get("Authorization"))
	}))
	defer other.Close()
	upstream := httptest.NewServer(http.RedirectHandler(other.URL, http.StatusPermanentRedirect))
	defer upstream.Close()

	ds := newTestDataSource(t, upstream.URL)
	err := ds.CallResource(context.Background(), &backend.CallResourceRequest{
		Method: http.MethodGet,
		Path:   "databases",
		URL:    "databases",
	}, &recordingSender{})
	if err == nil || !strings.Contains(err.Error(), "refusing redirect") {
		t.Errorf("error = %v, want a refused redirect", err)
	}
}

func TestCallResource_RejectsOversizedBody(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(make([]byte, maxResourceResponseBytes+1))
	}))
	defer upstream.Close()

	ds := newTestDataSource(t, upstream.URL)
	sender := &recordingSender{}
	err := ds.CallResource(context.Background(), &backend.CallResourceRequest{
		Method: http.MethodGet,
		Path:   "databases",
		URL:    "databases",
	}, sender)
	if err == nil {
		t.Fatal("expected error for oversized body, got nil")
	}
	if !strings.Contains(err.Error(), "exceeds") {
		t.Errorf("error = %q, want it to mention size limit", err.Error())
	}
}

// Shaped like the frames the server builds for a [time] query with two aggregations: see server/src/http/routes/grafana/frames.test.ts, "[time]".
const timeseriesFramesJSON = `[
  { "schema": {
      "meta": { "type": "timeseries-multi", "typeVersion": [0, 1] },
      "fields": [
        { "name": "time", "type": "time", "typeInfo": { "frame": "time.Time", "nullable": false } },
        { "name": "avg(temp)", "type": "number", "typeInfo": { "frame": "float64", "nullable": true } }
      ] },
    "data": { "values": [[1704067200000], [25.5]] } },
  { "schema": {
      "meta": { "type": "timeseries-multi", "typeVersion": [0, 1] },
      "fields": [
        { "name": "time", "type": "time", "typeInfo": { "frame": "time.Time", "nullable": false } },
        { "name": "avg(rpm)", "type": "number", "typeInfo": { "frame": "float64", "nullable": true } }
      ] },
    "data": { "values": [[1704067200000], [10]] } }
]`

// testQuery runs one query against an upstream serving the given response, and returns the data response alongside the request the adapter sent.
func testQuery(t *testing.T, headers map[string]string, status int, contentType, body string) (backend.DataResponse, *http.Request, []byte) {
	t.Helper()
	var gotReq http.Request
	var gotBody []byte
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotReq = *r
		gotBody, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	defer upstream.Close()

	resp, err := newTestDataSource(t, upstream.URL).QueryData(context.Background(), &backend.QueryDataRequest{
		Headers: headers,
		Queries: []backend.DataQuery{{
			RefID:         "A",
			JSON:          []byte(`{"spec":{"version":1,"database":"plant-1","table":"engine","aggregations":[{"column":"temp","fn":"avg"}]},"view":{"format":"table"}}`),
			TimeRange:     backend.TimeRange{From: time.Unix(0, 0).UTC(), To: time.Unix(60, 0).UTC()},
			Interval:      5 * time.Second,
			MaxDataPoints: 1440,
		}},
	})
	if err != nil {
		t.Fatalf("QueryData: %v", err)
	}
	return resp.Responses["A"], &gotReq, gotBody
}

func TestQuery_SendsSpecWithRangeAndInterval(t *testing.T) {
	_, req, body := testQuery(t, nil, http.StatusOK, "application/json", timeseriesFramesJSON)

	if req.Method != http.MethodPost || req.URL.Path != "/v1/grafana/query" {
		t.Errorf("request = %s %s, want POST /v1/grafana/query", req.Method, req.URL.Path)
	}

	var sent struct {
		Spec          json.RawMessage `json:"spec"`
		View          json.RawMessage `json:"view"`
		Range         map[string]any  `json:"range"`
		IntervalMs    int64           `json:"intervalMs"`
		MaxDataPoints *int64          `json:"maxDataPoints"`
	}
	if err := json.Unmarshal(body, &sent); err != nil {
		t.Fatalf("unmarshal sent body: %v", err)
	}
	want := `{"version":1,"database":"plant-1","table":"engine","aggregations":[{"column":"temp","fn":"avg"}]}`
	if string(sent.Spec) != want {
		t.Errorf("spec = %s, want it passed through verbatim as %s", sent.Spec, want)
	}
	if want := `{"format":"table"}`; string(sent.View) != want {
		t.Errorf("view = %s, want it passed through verbatim as %s", sent.View, want)
	}
	if sent.Range["from"] == nil || sent.Range["to"] == nil {
		t.Errorf("range = %v, want from and to", sent.Range)
	}
	if sent.IntervalMs != 5000 {
		t.Errorf("intervalMs = %d, want 5000", sent.IntervalMs)
	}
	// The server refuses an unknown key; the interval alone sets the time buckets.
	if sent.MaxDataPoints != nil {
		t.Errorf("maxDataPoints = %d, want it not sent", *sent.MaxDataPoints)
	}
}

// Alerting reads the raw frame, whatever format the rule's query was saved with.
func TestQuery_DropsViewForAlerts(t *testing.T) {
	_, _, body := testQuery(t, map[string]string{"FromAlert": "true"}, http.StatusOK, "application/json", timeseriesFramesJSON)

	var sent map[string]json.RawMessage
	if err := json.Unmarshal(body, &sent); err != nil {
		t.Fatalf("unmarshal sent body: %v", err)
	}
	if sent["view"] != nil {
		t.Errorf("view = %s, want it dropped", sent["view"])
	}
}

// A panel or rule saved against the previous query model has no spec; it is re-authored, not migrated.
func TestQuery_RefusesATargetWithNoSpec(t *testing.T) {
	for _, target := range []string{`{"type":"timeseries","aggregations":[]}`, `{"spec":null}`, ``} {
		resp := newTestDataSource(t, "http://unused").query(context.Background(), concurrent.Query{
			DataQuery: backend.DataQuery{RefID: "A", JSON: []byte(target)},
		}, false)

		// The source is left at its default, which is the plugin: we never reached the server.
		if resp.Status != backend.StatusBadRequest {
			t.Errorf("target %q: status = %v, want 400", target, resp.Status)
		}
		if !strings.Contains(resp.Error.Error(), "no spec") {
			t.Errorf("target %q: error = %q, want it to name the missing spec", target, resp.Error)
		}
	}
}

func TestQuery_DecodesJSONFrames(t *testing.T) {
	resp, _, sentBody := testQuery(t, nil, http.StatusOK, "application/json", timeseriesFramesJSON)

	if resp.Error != nil {
		t.Fatalf("query: %v", resp.Error)
	}
	if len(resp.Frames) != 2 {
		t.Fatalf("frames = %d, want 2", len(resp.Frames))
	}
	for i, frame := range resp.Frames {
		if frame.RefID != "A" {
			t.Errorf("frames[%d].RefID = %q, want A", i, frame.RefID)
		}
		if frame.Meta.Type != data.FrameTypeTimeSeriesMulti || frame.Meta.TypeVersion != (data.FrameTypeVersion{0, 1}) {
			t.Errorf("frames[%d] type = %q %v, want timeseries-multi [0 1]", i, frame.Meta.Type, frame.Meta.TypeVersion)
		}
		// The dataplane reader in server-side expressions refuses a nullable time field.
		if got := frame.Fields[0].Type(); got != data.FieldTypeTime {
			t.Errorf("frames[%d] time field = %v, want %v", i, got, data.FieldTypeTime)
		}
	}
	if got := resp.Frames[0].Meta.ExecutedQueryString; got != string(sentBody) {
		t.Errorf("ExecutedQueryString = %q, want the sent body %q", got, string(sentBody))
	}
	if got := resp.Frames[1].Meta.ExecutedQueryString; got != "" {
		t.Errorf("frames[1].ExecutedQueryString = %q, want it on the first frame only", got)
	}
	stats := resp.Frames[0].Meta.Stats
	if len(stats) != 2 ||
		stats[0].DisplayName != "A: Server round-trip time" || stats[0].Unit != "ms" ||
		stats[1].DisplayName != "A: Response size" || stats[1].Unit != "decbytes" {
		t.Fatalf("frames[0].Stats = %+v, want round trip in ms and response size in decbytes", stats)
	}
	if stats[1].Value != float64(len(timeseriesFramesJSON)) {
		t.Errorf("response size = %v, want %d", stats[1].Value, len(timeseriesFramesJSON))
	}
	if got := resp.Frames[1].Meta.Stats; len(got) != 0 {
		t.Errorf("frames[1].Stats = %+v, want them on the first frame only", got)
	}
}

// The server sends a typed frame with no fields for no data, never an empty array.
func TestQuery_RefusesAResponseWithNoFrame(t *testing.T) {
	resp, _, _ := testQuery(t, nil, http.StatusOK, "application/json", `[]`)

	if resp.Error == nil || resp.ErrorSource != backend.ErrorSourceDownstream {
		t.Fatalf("error = %v (%v), want a downstream error", resp.Error, resp.ErrorSource)
	}
}

func TestQuery_AddsNanosecondRemainderToTimestamps(t *testing.T) {
	body := `[{"schema":{"fields":[{"name":"time","type":"time","typeInfo":{"frame":"time.Time","nullable":false}}]},
	           "data":{"values":[[1704067200123,1704067201789]],"nanos":[[456000,12000]]}}]`
	resp, _, _ := testQuery(t, nil, http.StatusOK, "application/json", body)

	if resp.Error != nil {
		t.Fatalf("query: %v", resp.Error)
	}
	for i, want := range []time.Time{time.Unix(1704067200, 123456000), time.Unix(1704067201, 789012000)} {
		got, ok := resp.Frames[0].Fields[0].At(i).(time.Time)
		if !ok {
			t.Fatalf("time[%d] is %T", i, resp.Frames[0].Fields[0].At(i))
		}
		if !got.Equal(want) {
			t.Errorf("time[%d] = %v, want %v", i, got.UTC(), want.UTC())
		}
	}
}

func TestQuery_ReportsUpstreamErrors(t *testing.T) {
	tests := []struct {
		name        string
		status      int
		contentType string
		body        string
		wantSource  backend.ErrorSource
		wantParts   []string
	}{
		{
			name: "problem detail, then each offending field", status: http.StatusUnprocessableEntity,
			contentType: "application/problem+json",
			body: `{"status":422,"title":"Unprocessable Entity","detail":"unknown series sensors.temperature",
			        "errors":[{"field":"aggregations.0.fn","detail":"stored as min"}]}`,
			wantSource: backend.ErrorSourceDownstream,
			wantParts:  []string{"unknown series sensors.temperature", "aggregations.0.fn: stored as min"},
		},
		{
			name: "raw body when it is not a problem document", status: http.StatusBadGateway,
			contentType: "text/plain", body: "upstream is down",
			wantSource: backend.ErrorSourceDownstream,
			wantParts:  []string{"upstream is down"},
		},
		{
			// The one status we own: we built a spec the server rejected.
			name: "a validation failure is ours", status: http.StatusBadRequest,
			contentType: "application/problem+json",
			body:        `{"status":400,"title":"Bad Request","detail":"Validation failed"}`,
			wantSource:  backend.ErrorSourcePlugin,
			wantParts:   []string{"Validation failed"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			resp, _, _ := testQuery(t, nil, tt.status, tt.contentType, tt.body)

			if resp.Error == nil {
				t.Fatalf("expected an error for a %d", tt.status)
			}
			if resp.Status != backend.Status(tt.status) {
				t.Errorf("status = %v, want %d", resp.Status, tt.status)
			}
			if resp.ErrorSource != tt.wantSource {
				t.Errorf("ErrorSource = %v, want %v", resp.ErrorSource, tt.wantSource)
			}
			for _, want := range tt.wantParts {
				if !strings.Contains(resp.Error.Error(), want) {
					t.Errorf("error = %q, want it to contain %q", resp.Error.Error(), want)
				}
			}
		})
	}
}

func TestQuery_KeepsTheServersFrameMeta(t *testing.T) {
	body := `[{"schema":{"meta":{"type":"heatmap-cells","stats":[{"displayName":"Postgres query time","unit":"ms","value":3}]},
	            "fields":[{"name":"v","type":"number","typeInfo":{"frame":"float64","nullable":true}}]},
	           "data":{"values":[[1]]}}]`
	resp, _, sentBody := testQuery(t, nil, http.StatusOK, "application/json", body)

	meta := resp.Frames[0].Meta
	if meta.Type != "heatmap-cells" {
		t.Errorf("meta.Type = %q, want heatmap-cells", meta.Type)
	}
	if meta.ExecutedQueryString != string(sentBody) {
		t.Error("ExecutedQueryString not set on a frame that came with a meta")
	}
	if len(meta.Stats) != 3 || meta.Stats[0].DisplayName != "A: Postgres query time" || meta.Stats[0].Value != 3 {
		t.Errorf("meta.Stats = %+v, want the server's Postgres query time first, labeled by refId", meta.Stats)
	}
}

// An API caller or provisioned panel may save `"view": null`; the server refuses it.
func TestBuildQueryBody_DropsANullView(t *testing.T) {
	body, err := buildQueryBody(backend.DataQuery{JSON: []byte(`{"spec":{"version":1},"view":null}`)}, false)
	if err != nil {
		t.Fatalf("buildQueryBody: %v", err)
	}
	var sent map[string]json.RawMessage
	if err := json.Unmarshal(body, &sent); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, ok := sent["view"]; ok {
		t.Errorf("view = %s, want it not sent", sent["view"])
	}
}

func TestBuildQueryBody_FloorsAMissingIntervalAt1ms(t *testing.T) {
	body, err := buildQueryBody(backend.DataQuery{JSON: []byte(`{"spec":{"version":1}}`)}, false)
	if err != nil {
		t.Fatalf("buildQueryBody: %v", err)
	}
	var sent struct {
		IntervalMs int64 `json:"intervalMs"`
	}
	if err := json.Unmarshal(body, &sent); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if sent.IntervalMs != 1 {
		t.Errorf("intervalMs = %d, want 1", sent.IntervalMs)
	}
}
