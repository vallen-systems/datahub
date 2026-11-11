//go:build mage
// +build mage

package main

import (
	// mage:import
	build "github.com/grafana/grafana-plugin-sdk-go/build"
)

// init retargets mage at the nested data source: read its plugin.json (instead of
// the app shell's at src/plugin.json which has no executable field), and emit the
// binary into dist/datasource/ so the executable path declared in
// src/datasource/plugin.json resolves correctly.
func init() {
	_ = build.SetBeforeBuildCallback(func(cfg build.Config) (build.Config, error) {
		cfg.PluginJSONPath = "src/datasource"
		cfg.OutputBinaryPath = "dist/datasource"
		return cfg, nil
	})
}

var Default = build.BuildAll
