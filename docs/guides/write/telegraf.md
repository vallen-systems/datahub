# Telegraf

[Telegraf](https://docs.influxdata.com/telegraf/v1/) collects data from sensors, machines and computers and sends it to DataHub as InfluxDB line protocol. It has [300+ inputs](https://docs.influxdata.com/telegraf/v1/plugins/), e.g. MQTT, Modbus and OPC UA.

## Example

This `telegraf.conf` sends the CPU, memory, disk, network and system metrics of the computer it runs on, e.g. the measurement PC, every 10 seconds:

```toml
[agent]
  interval = "10s"
  flush_interval = "10s"

[[inputs.cpu]]
[[inputs.mem]]
[[inputs.disk]]
[[inputs.net]]
  ignore_protocol_stats = true
[[inputs.system]]
  fieldexclude = ["uptime_format"]  # text; DataHub refuses strings

[[outputs.influxdb_v2]]
  urls = ["http://localhost:8000/influx"]  # DataHub address + /influx
  token = "<secret>"
  bucket = "system"  # the database; must exist
```

Each input becomes a table: `cpu`, `mem`, `disk`, `net` and `system`, tagged with the computer's `host` name.

With the 1.x output `[[outputs.influxdb]]`, set `database`, put the secret in `password` and set `skip_database_creation = true`.

## Popular inputs

Swap the inputs for the ones you need; each page has a sample config:

- [MQTT](https://docs.influxdata.com/telegraf/v1/input-plugins/mqtt_consumer/): IoT sensors and gateways
- [Modbus](https://docs.influxdata.com/telegraf/v1/input-plugins/modbus/): PLCs and meters
- [OPC UA](https://docs.influxdata.com/telegraf/v1/input-plugins/opcua/): industrial controllers and SCADA
- [HTTP](https://docs.influxdata.com/telegraf/v1/input-plugins/http/): REST APIs, e.g. weather services
- [Exec](https://docs.influxdata.com/telegraf/v1/input-plugins/exec/): your own script
- [All inputs](https://docs.influxdata.com/telegraf/v1/plugins/)

## Test and run

The database must exist; the first write creates the tables.

1. `telegraf --config telegraf.conf --test`: reads the inputs once and prints the lines without sending them. Each line becomes a row: the measurement is the table, then the tags and the fields.
2. `telegraf --config telegraf.conf --once`: reads once and sends.
3. Run Telegraf as usual, on Windows [as a service](https://docs.influxdata.com/telegraf/v1/install/).

## Tags and fields

Telegraf's tags and fields become DataHub [tags and fields](../../concepts/data-model.md#tags-and-fields). Keep tags to few distinct values.

String fields are refused. Map status texts to numbers with [`processors.enum`](https://github.com/influxdata/telegraf/tree/master/plugins/processors/enum), turn identifiers into tags with [`processors.converter`](https://github.com/influxdata/telegraf/tree/master/plugins/processors/converter), or drop them with `fieldexclude`.

## Troubleshooting

Check Telegraf's log: a `400` names the measurements whose new tag sets would exceed the [limit](../../concepts/data-model.md#limits), the first 10 refused lines (including lines past the table or column limit), and why.

| Symptom                                  | Cause and fix                                                                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401`                                    | The token is missing or wrong. Check the secret.                                                                                                                                                                                                  |
| `403`                                    | The token lacks `database:write` or this database. See [Target database](./index.md#target-database).                                                                                                                                             |
| `404 unknown database "system"`          | The database does not exist. Create it first.                                                                                                                                                                                                     |
| `400` for some lines, others stored      | Those lines have a string field or a [different type](../../concepts/data-model.md#databases-tables-and-columns) than before: correct the data. Or they would add a table, column or tag set past a [limit](../../concepts/data-model.md#limits). |
| Telegraf logs a failed `CREATE DATABASE` | With the 1.x output, set `skip_database_creation = true`.                                                                                                                                                                                         |
| Data seems missing                       | Telegraf stamps data with its computer's clock. Check that clock and the Grafana time range.                                                                                                                                                      |
| `413`                                    | The body exceeds 1 MiB after decompression. Lower Telegraf's `metric_batch_size`.                                                                                                                                                                 |
