# 24 small Lambda functions (Node.js 22, arm64), one zip each from backend/dist/<name>.
# Most functions share the non-secret runtime config from locals. Three functions are declared
# separately because their environment needs ids of resources that depend on Lambdas
# (ws-authorizer -> Cognito pool, job-snapshot -> CloudFront, events-fanout -> SSM param).

locals {
  lambda_defs = {
    "api-health"         = { role = "api", desc = "GET /api/health (public)" }
    "api-shop"           = { role = "api", desc = "GET /api/shop" }
    "api-news"           = { role = "api", desc = "GET /api/news" }
    "api-leaderboard"    = { role = "api", desc = "GET /api/leaderboard" }
    "api-me"             = { role = "api", desc = "GET /api/me (creates player on first call)" }
    "api-save"           = { role = "api", desc = "GET/POST /api/me/save (optimistic lock)" }
    "api-score"          = { role = "api", desc = "POST /api/me/score" }
    "api-shop-buy"       = { role = "api", desc = "POST /api/shop/buy -> Step Functions" }
    "api-orders"         = { role = "api", desc = "GET /api/orders, /api/orders/{orderId}" }
    "api-chat"           = { role = "api", desc = "GET /api/chat" }
    "api-presence"       = { role = "api", desc = "GET /api/presence" }
    "api-telemetry"      = { role = "api", desc = "POST /api/telemetry -> SQS" }
    "api-admin"          = { role = "api", desc = "POST /api/admin/{proxy+} (x-admin-key)" }
    "api-rooms"          = { role = "api", desc = "Rooms API: create/list/get/join/leave/ready/start" }
    "api-server"         = { role = "server", desc = "GET /api/server, POST /api/server/wake (EC2 Godot game server)" }
    "cognito-presignup"  = { role = "presignup", desc = "Cognito Pre Sign-Up: auto confirm" }
    "ws-connect"         = { role = "ws", desc = "WebSocket $connect" }
    "ws-disconnect"      = { role = "ws", desc = "WebSocket $disconnect" }
    "ws-message"         = { role = "ws", desc = "WebSocket $default (chat/ping/presence)" }
    "orders-stream"      = { role = "triggers", desc = "DynamoDB Streams consumer on Orders", timeout = 30 }
    "telemetry-consumer" = { role = "triggers", desc = "SQS consumer for telemetry", timeout = 30 }
    "job-rotate-shop"    = { role = "jobs", desc = "Scheduler: daily shop rotation", timeout = 30 }
    "job-cleanup"        = { role = "jobs", desc = "Scheduler: weekly cleanup", timeout = 30 }
  }
  extra_lambda_names = ["ws-authorizer", "events-fanout", "job-snapshot"]
}

data "archive_file" "lambda" {
  for_each    = local.lambda_defs
  type        = "zip"
  source_dir  = "${path.module}/../backend/dist/${each.key}"
  output_path = "${path.module}/../backend/dist/${each.key}.zip"
}

data "archive_file" "extra_lambda" {
  for_each    = toset(local.extra_lambda_names)
  type        = "zip"
  source_dir  = "${path.module}/../backend/dist/${each.key}"
  output_path = "${path.module}/../backend/dist/${each.key}.zip"
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each          = local.lambda_defs
  name              = "/aws/lambda/${local.name_prefix}-${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "extra_lambda" {
  for_each          = toset(local.extra_lambda_names)
  name              = "/aws/lambda/${local.name_prefix}-${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "lambda" {
  for_each = local.lambda_defs

  function_name    = "${local.name_prefix}-${each.key}"
  description      = each.value.desc
  role             = local.lambda_roles[each.value.role]
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = var.lambda_memory_mb
  timeout          = lookup(each.value, "timeout", 10)
  filename         = data.archive_file.lambda[each.key].output_path
  source_code_hash = data.archive_file.lambda[each.key].output_base64sha256

  environment {
    variables = local.lambda_common_env
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [
    aws_cloudwatch_log_group.lambda,
    aws_iam_role_policy.lambda_api,
    aws_iam_role_policy.lambda_ws,
    aws_iam_role_policy.lambda_triggers,
    aws_iam_role_policy.lambda_jobs,
    aws_iam_role_policy.lambda_authorizer,
    aws_iam_role_policy.lambda_presignup,
    aws_iam_role_policy.lambda_server,
  ]
}

resource "aws_lambda_function" "ws_authorizer" {
  function_name    = "${local.name_prefix}-ws-authorizer"
  description      = "WebSocket $connect REQUEST authorizer (Cognito JWT)"
  role             = aws_iam_role.lambda_authorizer.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = var.lambda_memory_mb
  timeout          = 10
  filename         = data.archive_file.extra_lambda["ws-authorizer"].output_path
  source_code_hash = data.archive_file.extra_lambda["ws-authorizer"].output_base64sha256

  environment {
    variables = merge(local.lambda_common_env, {
      USER_POOL_ID = aws_cognito_user_pool.players.id
      CLIENT_ID    = aws_cognito_user_pool_client.game.id
    })
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [aws_cloudwatch_log_group.extra_lambda, aws_iam_role_policy.lambda_authorizer]
}

resource "aws_lambda_function" "events_fanout" {
  function_name    = "${local.name_prefix}-events-fanout"
  description      = "EventBridge rule target: domain events -> WebSocket"
  role             = aws_iam_role.lambda_ws.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = var.lambda_memory_mb
  timeout          = 10
  filename         = data.archive_file.extra_lambda["events-fanout"].output_path
  source_code_hash = data.archive_file.extra_lambda["events-fanout"].output_base64sha256

  environment {
    variables = merge(local.lambda_common_env, {
      WS_ENDPOINT_PARAM = aws_ssm_parameter.ws_endpoint.name
    })
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [aws_cloudwatch_log_group.extra_lambda, aws_iam_role_policy.lambda_ws]
}

resource "aws_lambda_function" "job_snapshot" {
  function_name    = "${local.name_prefix}-job-snapshot"
  description      = "Scheduler: hourly leaderboard snapshot to S3 + CloudFront invalidation"
  role             = aws_iam_role.lambda_jobs.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = var.lambda_memory_mb
  timeout          = 60
  filename         = data.archive_file.extra_lambda["job-snapshot"].output_path
  source_code_hash = data.archive_file.extra_lambda["job-snapshot"].output_base64sha256

  environment {
    variables = merge(local.lambda_common_env, {
      CF_DISTRIBUTION_ID = aws_cloudfront_distribution.site.id
    })
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [aws_cloudwatch_log_group.extra_lambda, aws_iam_role_policy.lambda_jobs]
}

# DynamoDB Streams on Orders -> stats + custom metric.
resource "aws_lambda_event_source_mapping" "orders_stream" {
  event_source_arn                   = aws_dynamodb_table.orders.stream_arn
  function_name                      = aws_lambda_function.lambda["orders-stream"].arn
  starting_position                  = "TRIM_HORIZON"
  batch_size                         = 10
  maximum_batching_window_in_seconds = 5
}

# SQS telemetry queue -> counters.
resource "aws_lambda_event_source_mapping" "telemetry" {
  event_source_arn                   = aws_sqs_queue.telemetry.arn
  function_name                      = aws_lambda_function.lambda["telemetry-consumer"].arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 5
}
