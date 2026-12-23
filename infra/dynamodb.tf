# Ten small on-demand DynamoDB tables. No capacity to provision; pay per request.

resource "aws_dynamodb_table" "players" {
  name         = local.tables.players
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "playerId"
  attribute {
    name = "playerId"
    type = "S"
  }
  tags = { Name = local.tables.players }
}

resource "aws_dynamodb_table" "saves" {
  name         = local.tables.saves
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "playerId"
  attribute {
    name = "playerId"
    type = "S"
  }
  tags = { Name = local.tables.saves }
}

resource "aws_dynamodb_table" "inventory" {
  name         = local.tables.inventory
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "playerId"
  range_key    = "itemId"
  attribute {
    name = "playerId"
    type = "S"
  }
  attribute {
    name = "itemId"
    type = "S"
  }
  tags = { Name = local.tables.inventory }
}

resource "aws_dynamodb_table" "shop" {
  name         = local.tables.shop
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "itemId"
  attribute {
    name = "itemId"
    type = "S"
  }
  tags = { Name = local.tables.shop }
}

resource "aws_dynamodb_table" "orders" {
  name         = local.tables.orders
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "orderId"

  attribute {
    name = "orderId"
    type = "S"
  }
  attribute {
    name = "playerId"
    type = "S"
  }
  attribute {
    name = "createdAt"
    type = "S"
  }

  global_secondary_index {
    name            = "byPlayer"
    hash_key        = "playerId"
    range_key       = "createdAt"
    projection_type = "ALL"
  }

  stream_enabled   = true
  stream_view_type = "NEW_AND_OLD_IMAGES"

  tags = { Name = local.tables.orders }
}

resource "aws_dynamodb_table" "leaderboard" {
  name         = local.tables.leaderboard
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "board"
  range_key    = "sortKey"

  attribute {
    name = "board"
    type = "S"
  }
  attribute {
    name = "sortKey"
    type = "S"
  }
  attribute {
    name = "playerId"
    type = "S"
  }

  global_secondary_index {
    name            = "byPlayer"
    hash_key        = "playerId"
    range_key       = "board"
    projection_type = "ALL"
  }

  tags = { Name = local.tables.leaderboard }
}

resource "aws_dynamodb_table" "chat" {
  name         = local.tables.chat
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "roomId"
  range_key    = "messageKey"

  attribute {
    name = "roomId"
    type = "S"
  }
  attribute {
    name = "messageKey"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  tags = { Name = local.tables.chat }
}

resource "aws_dynamodb_table" "connections" {
  name         = local.tables.connections
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "connectionId"

  attribute {
    name = "connectionId"
    type = "S"
  }
  attribute {
    name = "playerId"
    type = "S"
  }

  global_secondary_index {
    name            = "byPlayer"
    hash_key        = "playerId"
    projection_type = "ALL"
  }

  tags = { Name = local.tables.connections }
}

resource "aws_dynamodb_table" "news" {
  name         = local.tables.news
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "channel"
  range_key    = "newsKey"

  attribute {
    name = "channel"
    type = "S"
  }
  attribute {
    name = "newsKey"
    type = "S"
  }

  tags = { Name = local.tables.news }
}

resource "aws_dynamodb_table" "stats" {
  name         = local.tables.stats
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "metric"
  range_key    = "day"

  attribute {
    name = "metric"
    type = "S"
  }
  attribute {
    name = "day"
    type = "S"
  }

  tags = { Name = local.tables.stats }
}

resource "aws_dynamodb_table" "rooms" {
  name         = local.tables.rooms
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "roomId"

  attribute {
    name = "roomId"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  tags = { Name = local.tables.rooms }
}

# Short-lived locks (TTL). Used by the game-server wake Lambda so two simultaneous players
# cannot both launch an EC2 instance when the scale-to-zero server is down.
resource "aws_dynamodb_table" "locks" {
  name         = "neh-locks"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  tags = { Name = "neh-locks" }
}
