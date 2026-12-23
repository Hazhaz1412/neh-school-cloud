locals {
  name_prefix = var.project
  account_id  = "227281812960"
  tags = {
    Project     = var.project
    Environment = var.environment
    ManagedBy   = "terraform"
  }

  # DynamoDB table names, shared by IAM policies, Lambda env and outputs.
  tables = {
    players     = "neh-players"
    saves       = "neh-saves"
    inventory   = "neh-inventory"
    shop        = var.shop_table_name
    orders      = "neh-orders"
    leaderboard = "neh-leaderboard"
    chat        = "neh-chat"
    connections = "neh-connections"
    news        = "neh-news"
    stats       = "neh-stats"
    rooms       = "neh-rooms"
  }

  table_arns              = [for t in local.tables : "arn:aws:dynamodb:${var.aws_region}:${local.account_id}:table/${t}"]
  table_arns_with_indexes = flatten([for arn in local.table_arns : [arn, "${arn}/index/*"]])

  site_bucket  = "${var.project}-site-${var.site_bucket_suffix}"
  state_bucket = "${var.project}-tfstate-${var.site_bucket_suffix}"

  # Names every Lambda uses for its environment; each lambda gets the full config (small, non-secret).
  lambda_common_env = {
    APP_REGION          = var.aws_region
    APP_VERSION         = var.app_version
    TABLE_PLAYERS       = local.tables.players
    TABLE_SAVES         = local.tables.saves
    TABLE_INVENTORY     = local.tables.inventory
    TABLE_SHOP          = local.tables.shop
    TABLE_ORDERS        = local.tables.orders
    TABLE_LEADERBOARD   = local.tables.leaderboard
    TABLE_CHAT          = local.tables.chat
    TABLE_CONNECTIONS   = local.tables.connections
    TABLE_NEWS          = local.tables.news
    TABLE_STATS         = local.tables.stats
    TABLE_ROOMS         = local.tables.rooms
    EVENT_BUS_NAME      = aws_cloudwatch_event_bus.neh.name
    SITE_BUCKET         = aws_s3_bucket.site.bucket
    TELEMETRY_QUEUE_URL = aws_sqs_queue.telemetry.url
    STATE_MACHINE_ARN   = aws_sfn_state_machine.checkout.arn
    ADMIN_SECRET_ARN    = aws_secretsmanager_secret.admin.arn
    ALERT_TOPIC_ARN     = aws_sns_topic.alerts.arn
    # The game server is launched on demand from this template and terminated when idle;
    # its public IP is read from the instance, not from a fixed Elastic IP.
    GAME_SERVER_PORT        = tostring(var.game_server_port)
    GAME_SERVER_TAG_KEY    = "neh-role"
    GAME_SERVER_TAG_VALUE  = "game-server"
    GAME_SERVER_LT_ID      = aws_launch_template.game_server.id
    GAME_SERVER_LT_VERSION = "$Default"
    SERVER_LOCK_TABLE      = aws_dynamodb_table.locks.name
  }
}
