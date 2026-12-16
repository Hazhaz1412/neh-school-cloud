# CloudWatch: alarms -> SNS, one dashboard, plus a monthly budget with alerts.

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${local.name_prefix}-api-5xx"
  alarm_description   = "HTTP API returns 5xx (Lambda or integration failures)"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5XXError"
  dimensions          = { ApiId = aws_apigatewayv2_api.http.id }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "shop_buy_errors" {
  alarm_name          = "${local.name_prefix}-shop-buy-errors"
  alarm_description   = "api-shop-buy Lambda errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.lambda["api-shop-buy"].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "orders_stream_errors" {
  alarm_name          = "${local.name_prefix}-orders-stream-errors"
  alarm_description   = "orders-stream Lambda errors (stats/metric pipeline)"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.lambda["orders-stream"].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "telemetry_dlq" {
  alarm_name          = "${local.name_prefix}-telemetry-dlq"
  alarm_description   = "Telemetry dead-letter queue has messages"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.telemetry_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "ws_errors" {
  alarm_name          = "${local.name_prefix}-ws-errors"
  alarm_description   = "WebSocket API integration errors"
  namespace           = "AWS/ApiGateway"
  metric_name         = "IntegrationError"
  dimensions          = { ApiId = aws_apigatewayv2_api.ws.id }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_dashboard" "neh" {
  dashboard_name = "${local.name_prefix}-online"

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "HTTP API — requests, 4xx, 5xx"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [
            ["AWS/ApiGateway", "Count", "ApiId", aws_apigatewayv2_api.http.id],
            ["AWS/ApiGateway", "4xx", "ApiId", aws_apigatewayv2_api.http.id],
            ["AWS/ApiGateway", "5xx", "ApiId", aws_apigatewayv2_api.http.id],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "Lambda — invocations (API handlers)"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [for k in ["api-health", "api-shop", "api-me", "api-shop-buy", "api-orders"] :
            ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.lambda[k].function_name]
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 6
        width  = 12
        height = 6
        properties = {
          title  = "Lambda — errors (key functions)"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = concat([for k in ["api-shop-buy", "orders-stream", "telemetry-consumer", "ws-message", "job-rotate-shop"] :
            ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.lambda[k].function_name]
            ], [
            ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.events_fanout.function_name],
            ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.job_snapshot.function_name],
          ])
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 6
        width  = 12
        height = 6
        properties = {
          title  = "Step Functions — checkout executions"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [
            ["AWS/States", "ExecutionStarted", "StateMachineArn", aws_sfn_state_machine.checkout.arn],
            ["AWS/States", "ExecutionSucceeded", "StateMachineArn", aws_sfn_state_machine.checkout.arn],
            ["AWS/States", "ExecutionFailed", "StateMachineArn", aws_sfn_state_machine.checkout.arn],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 12
        width  = 12
        height = 6
        properties = {
          title  = "Shop & game custom metrics"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [
            ["NEH/Shop", "OrdersCompleted", { "label" = "OrdersCompleted" }],
            ["NEH/Shop", "OrdersFailed", { "label" = "OrdersFailed" }],
            ["NEH/Game", "TelemetryEvents", { "label" = "TelemetryEvents" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 12
        width  = 12
        height = 6
        properties = {
          title  = "WebSocket — connect / message / errors"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [
            ["AWS/ApiGateway", "ConnectCount", "ApiId", aws_apigatewayv2_api.ws.id, "Stage", aws_apigatewayv2_stage.ws.name],
            ["AWS/ApiGateway", "MessageCount", "ApiId", aws_apigatewayv2_api.ws.id, "Stage", aws_apigatewayv2_stage.ws.name],
            ["AWS/ApiGateway", "IntegrationError", "ApiId", aws_apigatewayv2_api.ws.id],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 18
        width  = 12
        height = 6
        properties = {
          title  = "DynamoDB — consumed capacity (on-demand)"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [for t in ["orders", "leaderboard", "shop", "players"] :
            ["AWS/DynamoDB", "ConsumedWriteCapacityUnits", "TableName", local.tables[t]]
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 18
        width  = 12
        height = 6
        properties = {
          title  = "Telemetry queue / DLQ"
          region = var.aws_region
          view   = "timeSeries"
          stat   = "Sum"
          period = 300
          metrics = [
            ["AWS/SQS", "NumberOfMessagesSent", "QueueName", aws_sqs_queue.telemetry.name],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.telemetry.name],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.telemetry_dlq.name],
          ]
        }
      },
    ]
  })
}

# Monthly budget with SNS alerts (50 / 80 / 100% of the forecast).
resource "aws_budgets_budget" "monthly" {
  name         = "${local.name_prefix}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 50
    threshold_type            = "PERCENTAGE"
    notification_type         = "FORECASTED"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }

  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }

  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
}
