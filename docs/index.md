---
layout: home

hero:
  name: Vallen DataHub
  text: One place for all your measurement data
  tagline: Collect acoustic emission and other sensor data. Live Grafana dashboards and alerts without SQL.
  actions:
    - theme: brand
      text: What is DataHub?
      link: /introduction
    - theme: alt
      text: Get started
      link: /getting-started
    - theme: alt
      text: API reference
      link: /api/

features:
  # Icons: Lucide (ISC)
  - title: Live from Vallen AE Suite
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>'
    details: Upload hits, events and status while you measure. No scripts needed.
    link: /guides/write/vallen
  - title: Plug in any data source
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>'
    details: Write data with Telegraf (MQTT, OPC UA, …) or an InfluxDB client. No schema needed.
    link: /guides/write/
  - title: Built for Grafana
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/></svg>'
    details: One query editor for panels and alerts. Presets for time series, histograms and heatmaps.
    link: /guides/grafana/
  - title: Fast queries from hours to years
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>'
    details: Server-side aggregation keeps dashboards responsive over millions of data points.
    link: /concepts/query-model
  - title: MCP support
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>'
    details: Let AI agents like Claude browse and manage your databases, tables and tokens.
    link: /guides/mcp
  - title: Open source
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>'
    details: AGPL licensed. Run it with TimescaleDB and Grafana yourself via Docker Compose.
    link: /self-hosting/install
---
