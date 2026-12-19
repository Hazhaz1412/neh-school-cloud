variable "aws_region" {
  type    = string
  default = "ap-southeast-1"
}

variable "project" {
  type    = string
  default = "neh-school"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "app_version" {
  type    = string
  default = "1.0.0"
}

variable "shop_table_name" {
  type    = string
  default = "neh-shop-items"
}

variable "enable_waf" {
  description = "Attach AWS WAF (managed rules + rate limit) to CloudFront. Costs ~7 USD/month."
  type        = bool
  default     = true
}

variable "enable_ses" {
  description = "Reserved for email receipts; needs a verified SES identity, so off by default."
  type        = bool
  default     = false
}

variable "alert_email" {
  description = "Optional email subscribed to the SNS alerts topic (must confirm the subscription email)."
  type        = string
  default     = ""
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "site_bucket_suffix" {
  description = "Suffix to keep the global site bucket name unique."
  type        = string
  default     = "227281812960"
}

variable "lambda_memory_mb" {
  type    = number
  default = 256
}

variable "monthly_budget_usd" {
  type    = number
  default = 10
}

variable "game_server_instance_type" {
  description = "EC2 type for the headless Godot Night 1 game server (x86_64)."
  type        = string
  default     = "t3.small"
}

variable "game_server_port" {
  description = "UDP port the Godot game server listens on (ENet)."
  type        = number
  default     = 7777
}

variable "game_server_idle_minutes" {
  description = "Stop the EC2 game server after this many minutes with no players connected."
  type        = number
  default     = 5
}

variable "custom_domain" {
  description = "Stable public domain for the showcase + API (Cloudflare DNS -> CloudFront + ACM cert)."
  type        = string
  default     = "neh.astrialtech.com"
}

variable "cloudflare_zone_id" {
  description = "Cloudflare zone id of astrialtech.com (DNS managed by Terraform via CLOUDFLARE_API_TOKEN)."
  type        = string
  default     = "0cdf4cfb8fb034e84aae494b0f162f81"
}
