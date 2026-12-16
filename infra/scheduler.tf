# Scheduled jobs (EventBridge Scheduler), timezone Asia/Ho_Chi_Minh.

resource "aws_iam_role" "scheduler" {
  name               = "${local.name_prefix}-scheduler-role"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name = "invoke-jobs"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = [aws_lambda_function.lambda["job-rotate-shop"].arn, aws_lambda_function.job_snapshot.arn, aws_lambda_function.lambda["job-cleanup"].arn]
    }]
  })
}

resource "aws_scheduler_schedule" "rotate_shop" {
  name                         = "${local.name_prefix}-rotate-shop"
  description                  = "Daily shop rotation: featured item at -20%, broadcast over WebSocket"
  schedule_expression          = "cron(5 0 * * ? *)"
  schedule_expression_timezone = "Asia/Ho_Chi_Minh"
  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 5
  }
  target {
    arn      = aws_lambda_function.lambda["job-rotate-shop"].arn
    role_arn = aws_iam_role.scheduler.arn
    dead_letter_config {
      arn = aws_sqs_queue.telemetry_dlq.arn
    }
    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }
  }
}

resource "aws_scheduler_schedule" "snapshot" {
  name                         = "${local.name_prefix}-leaderboard-snapshot"
  description                  = "Hourly leaderboard snapshot to S3 + CloudFront invalidation"
  schedule_expression          = "cron(0 * * * ? *)"
  schedule_expression_timezone = "Asia/Ho_Chi_Minh"
  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 5
  }
  target {
    arn      = aws_lambda_function.job_snapshot.arn
    role_arn = aws_iam_role.scheduler.arn
    dead_letter_config {
      arn = aws_sqs_queue.telemetry_dlq.arn
    }
    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }
  }
}

resource "aws_scheduler_schedule" "cleanup" {
  name                         = "${local.name_prefix}-cleanup"
  description                  = "Weekly cleanup: stale WebSocket connections and expired PENDING orders"
  schedule_expression          = "cron(30 3 ? * SUN *)"
  schedule_expression_timezone = "Asia/Ho_Chi_Minh"
  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 30
  }
  target {
    arn      = aws_lambda_function.lambda["job-cleanup"].arn
    role_arn = aws_iam_role.scheduler.arn
    dead_letter_config {
      arn = aws_sqs_queue.telemetry_dlq.arn
    }
    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }
  }
}
