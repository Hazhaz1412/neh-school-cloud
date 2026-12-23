#!/usr/bin/env bash
# Uploads a Godot server build (Linux x86_64 export) to the artifact bucket and restarts the
# neh-server systemd unit on the EC2 game server through SSM (no SSH port is open).
# Usage: scripts/deploy_server.sh /path/to/test-neh-school [build_dir]
# The default build_dir is <game repo>/build/server (make it with:
#   godot --headless --path . --export-release "Linux Server" build/server/NEH-School-Server.x86_64
# in the game repo).
set -euo pipefail
GAME_DIR="${1:?usage: deploy_server.sh <game repo> [build_dir]}"
BUILD="${2:-$GAME_DIR/build/server}"
export AWS_PROFILE="${AWS_PROFILE:-astrialtech}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-1}"
cd "$(dirname "$0")/.."
if [ ! -f "$BUILD/NEH-School-Server.x86_64" ]; then
  echo "missing $BUILD/NEH-School-Server.x86_64 — run the export first" >&2
  exit 1
fi
BUCKET=$(terraform -chdir=infra output -raw game_artifacts_bucket)
# The game server is scale-to-zero: there may be no instance at all. Ask the wake Lambda to
# launch one from the launch template, then wait for it to appear and finish booting.
find_instance() {
  aws ec2 describe-instances \
    --filters Name=tag:neh-role,Values=game-server Name=instance-state-name,Values=pending,running,stopping,stopped \
    --query 'Reservations[].Instances[].InstanceId' --output text 2>/dev/null | awk '{print $1}'
}
INSTANCE=$(find_instance)
if [ -z "$INSTANCE" ]; then
  echo "no game server instance — asking neh-school-api-server to launch one…"
  aws lambda invoke --function-name neh-school-api-server \
    --payload '{"requestContext":{"http":{"method":"POST"}}}' \
    --cli-binary-format raw-in-base64-out /tmp/neh-wake.json >/dev/null
  for i in $(seq 1 30); do
    sleep 4
    INSTANCE=$(find_instance)
    [ -n "$INSTANCE" ] && break
  done
fi
[ -n "$INSTANCE" ] || { echo "game server did not launch" >&2; exit 1; }
STATE=$(aws ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].State.Name' --output text)
if [ "$STATE" != "running" ]; then
  aws ec2 wait instance-running --instance-ids "$INSTANCE"
fi
echo "instance $INSTANCE running"
echo "packing $BUILD -> /tmp/neh-server.tar.gz"
tar -czf /tmp/neh-server.tar.gz -C "$BUILD" .
ls -lh /tmp/neh-server.tar.gz
aws s3 cp --only-show-errors /tmp/neh-server.tar.gz "s3://$BUCKET/server/neh-server.tar.gz"
COMMAND_ID=$(aws ssm send-command \
  --instance-ids "$INSTANCE" \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["systemctl stop neh-server || true","/usr/local/bin/neh-fetch.sh force","systemctl enable neh-server","systemctl restart neh-server","sleep 6","systemctl is-active neh-server"]' \
  --comment "deploy NEH School game server" \
  --query 'Command.CommandId' --output text)
echo "ssm command $COMMAND_ID — waiting…"
for i in $(seq 1 60); do
  STATUS=$(aws ssm get-command-invocation --command-id "$COMMAND_ID" --instance-id "$INSTANCE" --query Status --output text 2>/dev/null || echo Pending)
  if [ "$STATUS" != "Pending" ] && [ "$STATUS" != "InProgress" ]; then
    aws ssm get-command-invocation --command-id "$COMMAND_ID" --instance-id "$INSTANCE" --query 'StandardOutputContent' --output text
    echo "status: $STATUS"
    [ "$STATUS" = "Success" ]
    exit $?
  fi
  sleep 2
done
echo "SSM command still running: $COMMAND_ID" >&2
exit 1
