# IAM (one role per job family), Secrets Manager (admin key), SSM Parameter Store (config), WAF.

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

locals {
  lambda_roles = {
    api        = aws_iam_role.lambda_api.arn
    ws         = aws_iam_role.lambda_ws.arn
    triggers   = aws_iam_role.lambda_triggers.arn
    jobs       = aws_iam_role.lambda_jobs.arn
    authorizer = aws_iam_role.lambda_authorizer.arn
    presignup  = aws_iam_role.lambda_presignup.arn
    server     = aws_iam_role.lambda_server.arn
  }
  lambda_logs_arns = [
    "arn:aws:logs:${var.aws_region}:${local.account_id}:log-group:/aws/lambda/${local.name_prefix}-*:*",
  ]
}

# --- api handlers ---------------------------------------------------------
resource "aws_iam_role" "lambda_api" {
  name               = "${local.name_prefix}-lambda-api"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda_api" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
  statement {
    sid       = "Tables"
    effect    = "Allow"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem", "dynamodb:Query", "dynamodb:Scan"]
    resources = local.table_arns_with_indexes
  }
  statement {
    sid       = "StartCheckout"
    effect    = "Allow"
    actions   = ["states:StartExecution"]
    resources = [aws_sfn_state_machine.checkout.arn]
  }
  statement {
    sid       = "TelemetryQueue"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.telemetry.arn]
  }
  statement {
    sid       = "AdminSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.admin.arn]
  }
  statement {
    sid       = "PublishRoomEvents"
    effect    = "Allow"
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.neh.arn]
  }
}

resource "aws_iam_role_policy" "lambda_api" {
  name   = "api"
  role   = aws_iam_role.lambda_api.id
  policy = data.aws_iam_policy_document.lambda_api.json
}

# --- websocket handlers (connect/disconnect/message/fanout) ---------------
resource "aws_iam_role" "lambda_ws" {
  name               = "${local.name_prefix}-lambda-ws"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda_ws" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
  statement {
    sid     = "Tables"
    effect  = "Allow"
    actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:Scan"]
    resources = [for arn in local.table_arns_with_indexes :
      arn if anytrue([for t in ["connections", "chat", "players", "rooms"] : strcontains(arn, "/${local.tables[t]}")])
    ]
  }
  statement {
    # ManageConnections needs the WebSocket API id, which in turn references these Lambdas;
    # wildcard over this account's execute-api arns avoids that dependency loop.
    sid       = "PostToConnections"
    effect    = "Allow"
    actions   = ["execute-api:ManageConnections"]
    resources = ["arn:aws:execute-api:${var.aws_region}:${local.account_id}:*/*"]
  }
  statement {
    sid       = "ReadWsEndpoint"
    effect    = "Allow"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:${local.account_id}:parameter/${local.name_prefix}/ws-endpoint"]
  }
}

resource "aws_iam_role_policy" "lambda_ws" {
  name   = "ws"
  role   = aws_iam_role.lambda_ws.id
  policy = data.aws_iam_policy_document.lambda_ws.json
}

# --- stream and queue consumers -------------------------------------------
resource "aws_iam_role" "lambda_triggers" {
  name               = "${local.name_prefix}-lambda-triggers"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda_triggers" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
  statement {
    sid     = "Tables"
    effect  = "Allow"
    actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query"]
    resources = [for arn in local.table_arns_with_indexes :
      arn if anytrue([for t in ["stats", "orders"] : strcontains(arn, "/${local.tables[t]}")])
    ]
  }
  statement {
    sid     = "OrdersStream"
    effect  = "Allow"
    actions = ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator", "dynamodb:ListStreams"]
    resources = [
      "arn:aws:dynamodb:${var.aws_region}:${local.account_id}:table/${local.tables.orders}/stream/*",
      "arn:aws:dynamodb:${var.aws_region}:${local.account_id}:table/${local.tables.orders}",
    ]
  }
  statement {
    sid       = "ConsumeTelemetry"
    effect    = "Allow"
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
    resources = [aws_sqs_queue.telemetry.arn, aws_sqs_queue.telemetry_dlq.arn]
  }
  statement {
    sid       = "Metrics"
    effect    = "Allow"
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["NEH/Shop", "NEH/Game"]
    }
  }
}

resource "aws_iam_role_policy" "lambda_triggers" {
  name   = "triggers"
  role   = aws_iam_role.lambda_triggers.id
  policy = data.aws_iam_policy_document.lambda_triggers.json
}

# --- scheduled jobs --------------------------------------------------------
resource "aws_iam_role" "lambda_jobs" {
  name               = "${local.name_prefix}-lambda-jobs"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda_jobs" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
  statement {
    sid     = "Tables"
    effect  = "Allow"
    actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem", "dynamodb:Query", "dynamodb:Scan"]
    resources = [for arn in local.table_arns_with_indexes :
      arn if anytrue([for t in ["shop", "leaderboard", "connections", "orders", "stats"] : strcontains(arn, "/${local.tables[t]}")])
    ]
  }
  statement {
    sid       = "SnapshotUpload"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.site.arn}/snapshots/*"]
  }
  statement {
    sid       = "InvalidateCdn"
    effect    = "Allow"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [aws_cloudfront_distribution.site.arn]
  }
  statement {
    sid       = "PublishEvents"
    effect    = "Allow"
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.neh.arn]
  }
}

resource "aws_iam_role_policy" "lambda_jobs" {
  name   = "jobs"
  role   = aws_iam_role.lambda_jobs.id
  policy = data.aws_iam_policy_document.lambda_jobs.json
}

# --- tiny roles: JWT authorizer, Cognito trigger ---------------------------
data "aws_iam_policy_document" "lambda_logs_only" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
}

resource "aws_iam_role" "lambda_authorizer" {
  name               = "${local.name_prefix}-lambda-authorizer"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy" "lambda_authorizer" {
  name   = "logs"
  role   = aws_iam_role.lambda_authorizer.id
  policy = data.aws_iam_policy_document.lambda_logs_only.json
}

resource "aws_iam_role" "lambda_presignup" {
  name               = "${local.name_prefix}-lambda-presignup"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy" "lambda_presignup" {
  name   = "logs"
  role   = aws_iam_role.lambda_presignup.id
  policy = data.aws_iam_policy_document.lambda_logs_only.json
}

# --- game server API: read EC2 state, start the stopped game server --------
resource "aws_iam_role" "lambda_server" {
  name               = "${local.name_prefix}-lambda-server"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda_server" {
  statement {
    sid       = "Logs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = local.lambda_logs_arns
  }
  statement {
    sid       = "GameServerState"
    effect    = "Allow"
    actions   = ["ec2:DescribeInstances"]
    resources = ["*"]
  }
  statement {
    sid       = "StartGameServer"
    effect    = "Allow"
    actions   = ["ec2:StartInstances", "ec2:StopInstances"]
    resources = ["arn:aws:ec2:${var.aws_region}:${local.account_id}:instance/*"]
  }
  statement {
    sid     = "CreateGameServer"
    effect  = "Allow"
    actions = ["ec2:RunInstances", "ec2:CreateTags"]
    resources = [
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:launch-template/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:instance/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:volume/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:network-interface/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:security-group/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:subnet/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:image/*",
      # Public AMI looked up from SSM (arn:aws:ec2:<region>::image/ami-...)
      "arn:aws:ec2:${var.aws_region}::image/*",
      "arn:aws:ec2:${var.aws_region}:${local.account_id}:elastic-ip/*",
    ]
  }
  statement {
    sid       = "PassGameServerRole"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.game_server.arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ec2.amazonaws.com"]
    }
  }
  statement {
    sid       = "WakeLock"
    effect    = "Allow"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.locks.arn]
  }
}

resource "aws_iam_role_policy" "lambda_server" {
  name   = "server"
  role   = aws_iam_role.lambda_server.id
  policy = data.aws_iam_policy_document.lambda_server.json
}

# --- admin shared secret + runtime config ---------------------------------
resource "random_password" "admin_key" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret" "admin" {
  name                    = "${local.name_prefix}/admin"
  description             = "x-admin-key for /api/admin/*"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "admin" {
  secret_id     = aws_secretsmanager_secret.admin.id
  secret_string = jsonencode({ adminKey = random_password.admin_key.result })
}

resource "aws_ssm_parameter" "online_enabled" {
  name  = "/${local.name_prefix}/online/enabled"
  type  = "String"
  value = "true"
}

resource "aws_ssm_parameter" "online_config" {
  name = "/${local.name_prefix}/online/config"
  type = "String"
  value = jsonencode({
    featuredRotation = true
    telemetry        = true
    version          = var.app_version
  })
}

# --- WAF on CloudFront (us-east-1, scope CLOUDFRONT) ------------------------
resource "aws_wafv2_web_acl" "edge" {
  count    = var.enable_waf ? 1 : 0
  provider = aws.us_east_1
  name     = "${local.name_prefix}-edge"
  scope    = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "managed-common"
    priority = 1
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesCommonRuleSet"
        vendor_name = "AWS"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "neh-common"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "managed-bad-inputs"
    priority = 2
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
        vendor_name = "AWS"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "neh-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "rate-limit"
    priority = 3
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = 2000
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "neh-rate-limit"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "neh-school-edge"
    sampled_requests_enabled   = true
  }
}
# CloudFront attaches the Web ACL through its own web_acl_id attribute (see storage.tf):
# AssociateWebACL does not accept CloudFront distribution ARNs.
