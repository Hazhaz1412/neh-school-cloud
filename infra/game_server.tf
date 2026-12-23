# Dedicated Godot game server for Night 1 co-op ("Chơi mạng").
# One t3.small (x86_64, 2 GB) running the game headless and listening on UDP 7777. The process
# writes /var/lib/neh-server/idle; a systemd timer powers the instance off after
# `game_server_idle_minutes` with no players, and POST /api/server/wake starts it again.

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

data "aws_ssm_parameter" "al2023_x86_64" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_s3_bucket" "game_artifacts" {
  bucket        = "${local.name_prefix}-game-artifacts-${var.site_bucket_suffix}"
  force_destroy = true
  tags          = merge(local.tags, { Name = "${local.name_prefix}-game-artifacts" })
}

resource "aws_s3_bucket_public_access_block" "game_artifacts" {
  bucket                  = aws_s3_bucket.game_artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "game_artifacts" {
  bucket = aws_s3_bucket.game_artifacts.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "game_server" {
  name               = "${local.name_prefix}-game-server"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
  tags               = local.tags
}

resource "aws_iam_role_policy_attachment" "game_server_ssm" {
  role       = aws_iam_role.game_server.id
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "game_server_s3" {
  name = "artifacts"
  role = aws_iam_role.game_server.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${aws_s3_bucket.game_artifacts.arn}/server/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.game_artifacts.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:${local.account_id}:log-group:/aws/ec2/${local.name_prefix}-game-server:*"
      },
    ]
  })
}

resource "aws_iam_instance_profile" "game_server" {
  name = "${local.name_prefix}-game-server"
  role = aws_iam_role.game_server.name
}

resource "aws_security_group" "game_server" {
  name        = "${local.name_prefix}-game-server"
  description = "NEH School Online game server: ENet on UDP 7777"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "Godot ENet game server"
    from_port   = var.game_server_port
    to_port     = var.game_server_port
    protocol    = "udp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(local.tags, { Name = "${local.name_prefix}-game-server" })
}

# Scale-to-zero: no EC2 instance lives in Terraform state. The wake Lambda creates one from
# this launch template on the first room action, and the game server terminates itself (not
# stop) after `game_server_idle_minutes` without players, so idle costs nothing — a stopped
# instance still paid for its EBS volume and public IPv4. The client reads the fresh public
# IP from GET /api/server.
resource "aws_launch_template" "game_server" {
  name_prefix   = "${local.name_prefix}-game-server-"
  image_id      = data.aws_ssm_parameter.al2023_x86_64.value
  instance_type = var.game_server_instance_type

  iam_instance_profile {
    name = aws_iam_instance_profile.game_server.name
  }

  network_interfaces {
    associate_public_ip_address = true
    delete_on_termination       = true
    security_groups             = [aws_security_group.game_server.id]
    subnet_id                   = sort(data.aws_subnets.default.ids)[0]
  }

  # The idle timer runs `shutdown -h now`; terminate makes the machine disappear so nothing
  # (EBS, public IPv4) keeps billing while nobody plays.
  instance_initiated_shutdown_behavior = "terminate"

  user_data = base64encode(templatefile("${path.module}/game_server_user_data.sh.tftpl", {
    game_artifacts_bucket = aws_s3_bucket.game_artifacts.bucket
    aws_region            = var.aws_region
    api_url               = "https://${var.custom_domain}"
    game_server_port      = var.game_server_port
    idle_minutes          = var.game_server_idle_minutes
  }))

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = 20
      volume_type           = "gp3"
      encrypted             = true
      delete_on_termination = true
    }
  }

  tag_specifications {
    resource_type = "instance"
    tags = merge(local.tags, {
      Name       = "${local.name_prefix}-game-server"
      "neh-role" = "game-server"
    })
  }

  tag_specifications {
    resource_type = "volume"
    tags          = merge(local.tags, { Name = "${local.name_prefix}-game-server" })
  }

  tags = merge(local.tags, { Name = "${local.name_prefix}-game-server" })

  depends_on = [
    aws_iam_role_policy_attachment.game_server_ssm,
    aws_iam_role_policy.game_server_s3,
    aws_s3_bucket.game_artifacts,
  ]
}

resource "aws_ssm_parameter" "game_artifacts_bucket" {
  name  = "/neh-school/game-artifacts-bucket"
  type  = "String"
  value = aws_s3_bucket.game_artifacts.bucket
}


