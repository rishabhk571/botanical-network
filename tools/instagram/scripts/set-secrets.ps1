# Stores the Worker's secrets with Wrangler. Run it yourself in a terminal, from tools/instagram:
#
#   powershell -ExecutionPolicy Bypass -File scripts/set-secrets.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/set-secrets.ps1 -Only GEMINI_API_KEY
#
# - GEMINI_API_KEY, IG_ACCESS_TOKEN and IG_APP_SECRET: Wrangler asks for each value (input
#   hidden); paste it from where the prompt says. GOOGLE_PLACES_API_KEY is optional: add -WithPlaces to the
#   full run, or set it later with -Only GOOGLE_PLACES_API_KEY.
# - APIFY_TOKEN is optional too (without it the Worker reads only a Reel's caption, since Instagram's
#   webhook carries no video): add -WithApify to the full run, or set it later with -Only APIFY_TOKEN.
# - IG_VERIFY_TOKEN and SYNC_BEARER_TOKEN are generated here, stored as secrets and written to
#   .local-tokens.txt (gitignored) so you can paste them into Meta's webhook form and the app's
#   Settings > Instagram inbox. They are never printed. Existing ones are reused; -Regenerate
#   makes new ones.
param(
  [string]$Only = '',
  [switch]$Regenerate,
  [switch]$WithPlaces,
  [switch]$WithApify
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$tokenFile = Join-Path (Get-Location) '.local-tokens.txt'
$saved = @{}
if ((Test-Path $tokenFile) -and -not $Regenerate) {
  foreach ($line in Get-Content $tokenFile) { if ($line -match '^([A-Z_]+)=(.+)$') { $saved[$Matches[1]] = $Matches[2] } }
}
function New-Token { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }

$generated = 'IG_VERIFY_TOKEN', 'SYNC_BEARER_TOKEN'
$where = @{
  GEMINI_API_KEY        = 'Google AI Studio > Get API key'
  GOOGLE_PLACES_API_KEY = 'Google Cloud console > APIs & Services > Credentials'
  IG_ACCESS_TOKEN       = 'Meta App Dashboard > Use cases > Customize > API setup with Unified login > Generate access tokens > Generate token'
  IG_APP_SECRET         = 'Meta App Dashboard > App settings > Basic > App secret (Show)'
  APIFY_TOKEN           = 'Apify Console > Settings > API & Integrations > Personal API tokens (copy)'
}
$asked = 'GEMINI_API_KEY', 'GOOGLE_PLACES_API_KEY', 'IG_ACCESS_TOKEN', 'IG_APP_SECRET', 'APIFY_TOKEN'
# GOOGLE_PLACES_API_KEY is optional (without it places are found with Nominatim), so a full run skips it
# unless -WithPlaces is given; add it later with -Only GOOGLE_PLACES_API_KEY.
$names = if ($Only) { @($Only) } else {
  ($asked | Where-Object { ($WithPlaces -or $_ -ne 'GOOGLE_PLACES_API_KEY') -and ($WithApify -or $_ -ne 'APIFY_TOKEN') }) + $generated
}

foreach ($name in $names) {
  if ($generated -contains $name) {
    if (-not $saved[$name]) { $saved[$name] = New-Token }
    Write-Host "Setting $name (generated, saved to .local-tokens.txt)"
    $saved[$name] | npx wrangler secret put $name | Out-Null
  } elseif ($asked -contains $name) {
    Write-Host "`nSetting $name - from $($where[$name])"
    Write-Host "Paste the value when Wrangler asks (it stays hidden):"
    npx wrangler secret put $name
  } else { throw "Unknown secret $name" }
  if ($LASTEXITCODE -ne 0) { throw "wrangler secret put $name failed" }
}

$lines = @('# Botanical Network Instagram inbox: generated tokens. Private; never commit (gitignored).',
           '# IG_VERIFY_TOKEN goes into Meta > Webhooks > Verify token.',
           '# SYNC_BEARER_TOKEN goes into the app: Settings > Instagram inbox > Sync token.')
foreach ($k in $generated) { if ($saved[$k]) { $lines += "$k=$($saved[$k])" } }
Set-Content -Path $tokenFile -Value $lines -Encoding utf8
Write-Host "`nDone. Generated tokens are in $tokenFile"
