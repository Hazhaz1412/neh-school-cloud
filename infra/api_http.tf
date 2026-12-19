# HTTP API (v2) behind CloudFront at /api/*.
# Public routes: health, shop, news, leaderboard, chat, presence, telemetry, admin (key-protected).
# Everything under /api/me and /api/orders requires a Cognito access token (JWT authorizer).

resource "aws_apigatewayv2_api" "http" {
  name          = "${local.name_prefix}-http"
  protocol_type = "HTTP"
  description   = "NEH School Online public API"

  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["GET", "POST", "OPTIONS"]
    allow_headers = ["authorization", "content-type", "x-admin-key"]
    max_age       = 600
  }

  tags = { Name = "${local.name_prefix}-http" }
}

resource "aws_cloudwatch_log_group" "http_access" {
  name              = "/aws/apigateway/${local.name_prefix}-http"
  retention_in_days = var.log_retention_days
}

data "aws_iam_policy_document" "apigw_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["apigateway.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "apigw_logs" {
  name               = "${local.name_prefix}-apigw-logs"
  assume_role_policy = data.aws_iam_policy_document.apigw_assume.json
}

resource "aws_iam_role_policy" "apigw_logs" {
  name = "logs"
  role = aws_iam_role.apigw_logs.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
      Resource = "arn:aws:logs:${var.aws_region}:${local.account_id}:*"
    }]
  })
}

# WebSocket stage access logging needs the account-level API Gateway CloudWatch role.
resource "aws_api_gateway_account" "this" {
  cloudwatch_role_arn = aws_iam_role.apigw_logs.arn
  depends_on          = [aws_iam_role_policy.apigw_logs]
}

resource "aws_apigatewayv2_authorizer" "jwt" {
  api_id           = aws_apigatewayv2_api.http.id
  name             = "cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.players.id}"
    audience = [aws_cognito_user_pool_client.game.id]
  }
}

locals {
  # lambda key -> the handlers that need their own integration
  http_functions = toset([
    "api-health", "api-shop", "api-news", "api-leaderboard", "api-me", "api-save",
    "api-score", "api-shop-buy", "api-orders", "api-chat", "api-presence", "api-telemetry", "api-admin", "api-rooms",
    "api-server",
  ])

  http_routes = {
    health       = { route_key = "GET /api/health", lambda = "api-health", auth = false }
    shop         = { route_key = "GET /api/shop", lambda = "api-shop", auth = false }
    news         = { route_key = "GET /api/news", lambda = "api-news", auth = false }
    leaderboard  = { route_key = "GET /api/leaderboard", lambda = "api-leaderboard", auth = false }
    chat         = { route_key = "GET /api/chat", lambda = "api-chat", auth = false }
    presence     = { route_key = "GET /api/presence", lambda = "api-presence", auth = false }
    telemetry    = { route_key = "POST /api/telemetry", lambda = "api-telemetry", auth = false }
    admin        = { route_key = "POST /api/admin/{proxy+}", lambda = "api-admin", auth = false }
    me           = { route_key = "GET /api/me", lambda = "api-me", auth = true }
    me_equip     = { route_key = "POST /api/me/equip", lambda = "api-me", auth = true }
    me_profile   = { route_key = "POST /api/me/profile", lambda = "api-me", auth = true }
    save_get     = { route_key = "GET /api/me/save", lambda = "api-save", auth = true }
    save_post    = { route_key = "POST /api/me/save", lambda = "api-save", auth = true }
    score        = { route_key = "POST /api/me/score", lambda = "api-score", auth = true }
    buy          = { route_key = "POST /api/shop/buy", lambda = "api-shop-buy", auth = true }
    orders       = { route_key = "GET /api/orders", lambda = "api-orders", auth = true }
    order        = { route_key = "GET /api/orders/{orderId}", lambda = "api-orders", auth = true }
    rooms_create = { route_key = "POST /api/rooms", lambda = "api-rooms", auth = true }
    rooms_list   = { route_key = "GET /api/rooms", lambda = "api-rooms", auth = true }
    room_get     = { route_key = "GET /api/rooms/{code}", lambda = "api-rooms", auth = true }
    room_join    = { route_key = "POST /api/rooms/{code}/join", lambda = "api-rooms", auth = true }
    room_leave   = { route_key = "POST /api/rooms/{code}/leave", lambda = "api-rooms", auth = true }
    room_ready   = { route_key = "POST /api/rooms/{code}/ready", lambda = "api-rooms", auth = true }
    room_start   = { route_key = "POST /api/rooms/{code}/start", lambda = "api-rooms", auth = true }
    server_get   = { route_key = "GET /api/server", lambda = "api-server", auth = false }
    server_wake  = { route_key = "POST /api/server/wake", lambda = "api-server", auth = true }
  }
}

resource "aws_apigatewayv2_integration" "http" {
  for_each = local.http_functions

  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.lambda[each.key].invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 15000
}

resource "aws_apigatewayv2_route" "http" {
  for_each = local.http_routes

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.value.route_key
  target             = "integrations/${aws_apigatewayv2_integration.http[each.value.lambda].id}"
  authorization_type = each.value.auth ? "JWT" : "NONE"
  authorizer_id      = each.value.auth ? aws_apigatewayv2_authorizer.jwt.id : null
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.http_access.arn
    format = jsonencode({
      requestId        = "$context.requestId"
      ip               = "$context.identity.sourceIp"
      requestTime      = "$context.requestTime"
      httpMethod       = "$context.httpMethod"
      routeKey         = "$context.routeKey"
      status           = "$context.status"
      protocol         = "$context.protocol"
      responseLength   = "$context.responseLength"
      integrationError = "$context.integrationErrorMessage"
    })
  }

  default_route_settings {
    throttling_burst_limit   = 50
    throttling_rate_limit    = 25
    detailed_metrics_enabled = true
    logging_level            = "INFO"
  }

  depends_on = [aws_iam_role_policy.apigw_logs]
}

resource "aws_lambda_permission" "http" {
  for_each = local.http_functions

  statement_id  = "AllowHttpApiInvoke-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lambda[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
