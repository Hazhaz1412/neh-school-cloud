# Player accounts: a Cognito user pool with username+password sign-in.
# The Pre Sign-Up trigger confirms accounts immediately (no email step); access tokens
# are verified by API Gateway (JWT authorizer) and by the WebSocket authorizer Lambda.

resource "aws_cognito_user_pool" "players" {
  name = "${local.name_prefix}-players"
  username_configuration {
    case_sensitive = false
  }
  password_policy {
    minimum_length                   = 8
    require_lowercase                = true
    require_uppercase                = false
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 1
  }
  mfa_configuration = "OFF"

  admin_create_user_config {
    allow_admin_create_user_only = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  lambda_config {
    pre_sign_up = aws_lambda_function.lambda["cognito-presignup"].arn
  }

  tags = { Name = "${local.name_prefix}-players" }
}

resource "aws_lambda_permission" "cognito_presignup" {
  statement_id  = "AllowCognitoInvokePreSignUp"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lambda["cognito-presignup"].function_name
  principal     = "cognito-idp.amazonaws.com"
  source_arn    = aws_cognito_user_pool.players.arn
}

resource "aws_cognito_user_pool_client" "game" {
  name         = "${local.name_prefix}-game-client"
  user_pool_id = aws_cognito_user_pool.players.id

  generate_secret = false
  explicit_auth_flows = [
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]
  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 30

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
}
