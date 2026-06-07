#!/bin/bash
# push-to-github.sh
# Creates a new GitHub repo and pushes all files in one go.
# Run this once from your machine after cloning/downloading the project.
#
# Usage:
#   chmod +x push-to-github.sh
#   ./push-to-github.sh YOUR_GITHUB_TOKEN YOUR_GITHUB_USERNAME
#
# Get a token at: https://github.com/settings/tokens/new
# Required scopes: repo (Full control of private repositories)

set -e

TOKEN="$1"
USERNAME="$2"
REPO_NAME="gologin-profiles-warmup"
DESCRIPTION="Automated Twitter/X account warmup agent using GoLogin cloud browser profiles. Daily GitHub Actions, self-contained dashboard."

if [ -z "$TOKEN" ] || [ -z "$USERNAME" ]; then
  echo "Usage: ./push-to-github.sh YOUR_GITHUB_TOKEN YOUR_GITHUB_USERNAME"
  echo ""
  echo "Get a token at: https://github.com/settings/tokens/new"
  echo "Required scope: repo"
  exit 1
fi

echo "Creating repository $USERNAME/$REPO_NAME..."

# Create the repo via GitHub API
HTTP_CODE=$(curl -s -o /tmp/gh_create_response.json -w "%{http_code}" \
  -X POST https://api.github.com/user/repos \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: application/vnd.github.v3+json" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"$REPO_NAME\",
    \"description\": \"$DESCRIPTION\",
    \"private\": false,
    \"auto_init\": false
  }")

if [ "$HTTP_CODE" = "201" ]; then
  echo "✓ Repository created: https://github.com/$USERNAME/$REPO_NAME"
elif [ "$HTTP_CODE" = "422" ]; then
  echo "Repository already exists — pushing to existing repo"
else
  echo "Error creating repo (HTTP $HTTP_CODE):"
  cat /tmp/gh_create_response.json
  exit 1
fi

# Set up git and push
echo ""
echo "Pushing files..."

# Configure git if not already set
git config --global user.email "$USERNAME@users.noreply.github.com" 2>/dev/null || true
git config --global user.name "$USERNAME" 2>/dev/null || true

# Init repo if needed
if [ ! -d ".git" ]; then
  git init
  git checkout -b main
fi

# Set the remote (overwrite if exists)
git remote remove origin 2>/dev/null || true
git remote add origin "https://$TOKEN@github.com/$USERNAME/$REPO_NAME.git"

# Stage and commit everything
git add -A
git diff --cached --quiet || git commit -m "Initial release — warmup agent with dashboard and security guard"

# Push
git push -u origin main --force

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "✓ Done! Your repo is live:"
echo "  https://github.com/$USERNAME/$REPO_NAME"
echo ""
echo "Next steps:"
echo "  1. Go to Settings → Secrets → Actions"
echo "  2. Add GL_API_TOKEN and PROFILES secrets"
echo "  3. Run the dashboard: node dashboard/server.js"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
