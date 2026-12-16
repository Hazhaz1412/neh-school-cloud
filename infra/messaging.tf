# Messaging: telemetry queue (+DLQ), alerts topic, custom event bus with archive.

resource "aws_sqs_queue" "telemetry_dlq" {
  name                      = "${local.name_prefix}-telemetry-dlq"
  message_retention_seconds = 4 * 86400
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "telemetry" {
  name                       = "${local.name_prefix}-telemetry"
  visibility_timeout_seconds = 30
  message_retention_seconds  = 4 * 86400
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.telemetry_dlq.arn
    maxReceiveCount     = 3
  })
}

# Ops alerts: CloudWatch alarms and the budget publish here.
data "aws_iam_policy_document" "alerts_topic" {
  statement {
    sid     = "AllowServicesPublish"
    effect  = "Allow"
    actions = ["SNS:Publish"]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com", "budgets.amazonaws.com"]
    }
    resources = ["arn:aws:sns:${var.aws_region}:${local.account_id}:${local.name_prefix}-alerts"]
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_sns_topic" "alerts" {
  name              = "${local.name_prefix}-alerts"
  kms_master_key_id = "alias/aws/sns"
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts_topic.json
}

resource "aws_sns_topic_subscription" "alert_email" {
  count     = var.alert_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# Custom bus: shop / news / checkout domain events, consumed by the fan-out Lambda.
resource "aws_cloudwatch_event_bus" "neh" {
  name = "${local.name_prefix}-events"
}

resource "aws_cloudwatch_event_archive" "neh" {
  name             = "${local.name_prefix}-events-archive"
  event_source_arn = aws_cloudwatch_event_bus.neh.arn
  retention_days   = 7
}

resource "aws_cloudwatch_event_rule" "fanout" {
  name           = "${local.name_prefix}-fanout"
  event_bus_name = aws_cloudwatch_event_bus.neh.name
  description    = "Domain events turned into WebSocket messages"
  event_pattern = jsonencode({
    source        = [{ prefix = "neh." }]
    "detail-type" = ["OrderCompleted", "ShopRotated", "NewsPublished", "RoomUpdated"]
  })
}

resource "aws_cloudwatch_event_target" "fanout" {
  rule           = aws_cloudwatch_event_rule.fanout.name
  event_bus_name = aws_cloudwatch_event_bus.neh.name
  target_id      = "events-fanout"
  arn            = aws_lambda_function.events_fanout.arn

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 3
  }
  dead_letter_config {
    arn = aws_sqs_queue.telemetry_dlq.arn
  }
}

resource "aws_lambda_permission" "events_fanout" {
  statement_id  = "AllowEventBridgeFanout"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.events_fanout.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.fanout.arn
}
