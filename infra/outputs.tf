output "site_url" {
  value       = "https://${var.custom_domain}"
  description = "Stable public showcase + API URL (Cloudflare DNS -> CloudFront)"
}

output "site_url_cloudfront" {
  value       = "https://${aws_cloudfront_distribution.site.domain_name}"
  description = "CloudFront distribution hostname (kept for debugging)"
}

output "custom_domain" {
  value = var.custom_domain
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "http_api_endpoint" {
  value = aws_apigatewayv2_api.http.api_endpoint
}

output "ws_url" {
  value = "wss://${aws_apigatewayv2_api.ws.id}.execute-api.${var.aws_region}.amazonaws.com/${aws_apigatewayv2_stage.ws.name}"
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.players.id
}

output "cognito_client_id" {
  value = aws_cognito_user_pool_client.game.id
}

output "aws_region" {
  value = var.aws_region
}

output "site_bucket" {
  value = aws_s3_bucket.site.bucket
}

output "dynamodb_tables" {
  value = local.tables
}

output "checkout_state_machine_arn" {
  value = aws_sfn_state_machine.checkout.arn
}

output "event_bus_name" {
  value = aws_cloudwatch_event_bus.neh.name
}

output "alerts_topic_arn" {
  value = aws_sns_topic.alerts.arn
}

output "dashboard_name" {
  value = aws_cloudwatch_dashboard.neh.dashboard_name
}

output "admin_secret_arn" {
  value       = aws_secretsmanager_secret.admin.arn
  description = "Read with: aws secretsmanager get-secret-value --secret-id <arn>"
}

output "ws_endpoint_ssm_parameter" {
  value = aws_ssm_parameter.ws_endpoint.name
}

output "game_server_host" {
  value       = aws_eip.game_server.public_ip
  description = "Public host of the Godot Night 1 game server (UDP game_server_port)"
}

output "game_server_port" {
  value       = var.game_server_port
  description = "UDP port of the Godot game server (ENet)"
}

output "game_server_instance_id" {
  value = aws_instance.game_server.id
}

output "game_artifacts_bucket" {
  value       = aws_s3_bucket.game_artifacts.bucket
  description = "Upload server build with scripts/deploy_server.sh"
}
