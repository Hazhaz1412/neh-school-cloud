# WebSocket API: $connect (with REQUEST authorizer validating the Cognito access token),
# $disconnect, $default (chat / ping / presence). Connections live in DynamoDB.

resource "aws_apigatewayv2_api" "ws" {
  name                       = "${local.name_prefix}-ws"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
  description                = "NEH School Online live channel"

  tags = { Name = "${local.name_prefix}-ws" }
}

resource "aws_apigatewayv2_authorizer" "ws" {
  api_id           = aws_apigatewayv2_api.ws.id
  name             = "cognito-request-authorizer"
  authorizer_type  = "REQUEST"
  authorizer_uri   = "arn:aws:apigateway:${var.aws_region}:lambda:path/2015-03-31/functions/${aws_lambda_function.ws_authorizer.arn}/invocations"
  identity_sources = ["route.request.querystring.token"]
}

resource "aws_lambda_permission" "ws_authorizer" {
  statement_id  = "AllowWsAuthorizer"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ws_authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/authorizers/${aws_apigatewayv2_authorizer.ws.id}"
}

resource "aws_cloudwatch_log_group" "ws_access" {
  name              = "/aws/apigateway/${local.name_prefix}-ws"
  retention_in_days = var.log_retention_days
}

locals {
  ws_routes = {
    connect    = { route_key = "$connect", lambda = "ws-connect", auth = true }
    disconnect = { route_key = "$disconnect", lambda = "ws-disconnect", auth = false }
    default    = { route_key = "$default", lambda = "ws-message", auth = false }
  }
}

resource "aws_apigatewayv2_integration" "ws" {
  for_each = local.ws_routes

  api_id           = aws_apigatewayv2_api.ws.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.lambda[each.value.lambda].invoke_arn
}

resource "aws_apigatewayv2_route" "ws" {
  for_each = local.ws_routes

  api_id             = aws_apigatewayv2_api.ws.id
  route_key          = each.value.route_key
  target             = "integrations/${aws_apigatewayv2_integration.ws[each.key].id}"
  authorization_type = each.value.auth ? "CUSTOM" : "NONE"
  authorizer_id      = each.value.auth ? aws_apigatewayv2_authorizer.ws.id : null
}

resource "aws_apigatewayv2_stage" "ws" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = "prod"
  auto_deploy = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.ws_access.arn
    format = jsonencode({
      requestId    = "$context.requestId"
      ip           = "$context.identity.sourceIp"
      routeKey     = "$context.routeKey"
      status       = "$context.status"
      connectionId = "$context.connectionId"
      errorMsg     = "$context.error.message"
    })
  }

  default_route_settings {
    throttling_burst_limit = 50
    throttling_rate_limit  = 25
  }

  depends_on = [aws_iam_role_policy.apigw_logs, aws_api_gateway_account.this]
}

# Endpoint the fan-out Lambda reads at cold start (keeps the Lambda env free of API ids).
resource "aws_ssm_parameter" "ws_endpoint" {
  name  = "/${local.name_prefix}/ws-endpoint"
  type  = "String"
  value = "https://${aws_apigatewayv2_api.ws.id}.execute-api.${var.aws_region}.amazonaws.com/${aws_apigatewayv2_stage.ws.name}"
}

resource "aws_lambda_permission" "ws" {
  for_each = local.ws_routes

  statement_id  = "AllowWsInvoke-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lambda[each.value.lambda].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/*/*"
}
