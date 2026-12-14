# Set up alerts

Grafana alert rules query DataHub with the same [query editor](./query.md#query-editor) as dashboards, and notify by email or chat.

## Example

Alert when a channel's hit amplitude exceeds 95 dB. In Alerting → Alert rules → New alert rule:

1. Name: `Hit amplitude above 95 dB`.
2. Query **A**: table `2`, aggregation `max` of `A`, dimension `CHAN`. Without a **Time** dimension, it returns one max per channel over the query's time range, set under **Options**.

   ![Query A returns one max(A) per CHAN](../../images/grafana-alert-query.png)

3. Expression **B**: **Threshold**, input `A`, **IS ABOVE** `95`. Each channel is its own alert instance.

   ![Threshold B: A is above 95; CHAN 1 to 4 firing](../../images/grafana-alert-condition.png)

Saving needs a folder and an evaluation group. For email or chat, add a contact point under Alerting → Contact points and pick it in the rule. Email needs [SMTP](../../self-hosting/configuration.md#grafana-options).

## What an alert can evaluate

An alert query takes one aggregation, ignores **Format** and doesn't resolve dashboard variables: use literal names. Alert rules can't use transformations; combine queries with a **Math** expression.

| Dimensions          | Alert sees                                                                                                            | Condition              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| none                | One number                                                                                                            | Threshold              |
| tags                | One number per tag value                                                                                              | Threshold              |
| Time (and tags)     | One series per tag value                                                                                              | Reduce, then Threshold |
| Time and a field    | One series per bucket; a bucket that appears later is a new alert instance (the editor still shows **Not alertable**) | Reduce, then Threshold |
| fields without Time | Not alertable                                                                                                         |                        |

With **Time**, add a **Reduce** expression (e.g. **Max** of `A`) and use it as the Threshold's input.

The editor shows **Not alertable** next to **Format**: hover its icon for the reason.

For folders, evaluation and notifications, see the [Grafana alerting docs](https://grafana.com/docs/grafana/latest/alerting/).
