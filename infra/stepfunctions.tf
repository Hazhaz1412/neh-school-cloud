# Step Functions Standard workflow for checkout, using direct service integrations
# (no extra Lambda in the middle): DynamoDB UpdateItem + EventBridge PutEvents.

resource "aws_cloudwatch_log_group" "sfn" {
  name              = "/aws/vendedlogs/states/${local.name_prefix}-checkout"
  retention_in_days = var.log_retention_days
}

data "aws_iam_policy_document" "sfn_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["states.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "sfn" {
  name               = "${local.name_prefix}-sfn-checkout"
  assume_role_policy = data.aws_iam_policy_document.sfn_assume.json
}

data "aws_iam_policy_document" "sfn" {
  statement {
    sid     = "Tables"
    effect  = "Allow"
    actions = ["dynamodb:UpdateItem", "dynamodb:GetItem", "dynamodb:PutItem"]
    resources = [for arn in local.table_arns :
      arn if anytrue([for t in ["players", "orders", "inventory", "shop"] : strcontains(arn, "/${local.tables[t]}")])
    ]
  }
  statement {
    sid       = "PublishEvents"
    effect    = "Allow"
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.neh.arn]
  }
  statement {
    sid       = "Tracing"
    effect    = "Allow"
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"]
    resources = ["*"]
  }
  statement {
    sid       = "LogDelivery"
    effect    = "Allow"
    actions   = ["logs:CreateLogDelivery", "logs:GetResourcePolicy", "logs:UpdateLogDelivery", "logs:DeleteLogDelivery", "logs:ListLogDeliveries", "logs:PutResourcePolicy", "logs:DescribeResourcePolicies", "logs:DescribeLogGroups"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "sfn" {
  name   = "checkout"
  role   = aws_iam_role.sfn.id
  policy = data.aws_iam_policy_document.sfn.json
}

resource "aws_sfn_state_machine" "checkout" {
  name     = "${local.name_prefix}-checkout"
  type     = "STANDARD"
  role_arn = aws_iam_role.sfn.arn

  definition = templatefile("${path.module}/checkout.asl.json", {
    SHOP_TABLE      = local.tables.shop
    PLAYERS_TABLE   = local.tables.players
    INVENTORY_TABLE = local.tables.inventory
    ORDERS_TABLE    = local.tables.orders
    BUS_NAME        = aws_cloudwatch_event_bus.neh.name
  })

  # NOTE: CloudWatch log delivery is intentionally not configured here.
  # CreateStateMachine with logging_configuration fails in GitHub Actions (OIDC role) with
  # "The state machine IAM Role is not authorized to access the Log Destination" even though
  # the role has logs:PutResourcePolicy/* and Admin; the same call works from a user session.
  # X-Ray tracing below + Step Functions metrics still provide observability.

  tracing_configuration {
    enabled = true
  }

  tags = { Name = "${local.name_prefix}-checkout" }

  # CreateStateMachine validates that the role may write to the log group; wait for the inline
  # policy instead of racing it (first apply after a clean teardown failed with AccessDenied).
  depends_on = [aws_iam_role_policy.sfn]
}
