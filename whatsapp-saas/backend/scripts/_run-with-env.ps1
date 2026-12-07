param([string]$Script, [string]$OutFile = "")
# Carrega envs do backend (sem imprimir) e roda um script de teste real. Valores nunca são exibidos.
$v = Get-Content (Join-Path $PSScriptRoot "..\..\..\tmp-be-vars.json") -Raw | ConvertFrom-Json
foreach ($n in ($v | Get-Member -MemberType NoteProperty).Name) {
  if ($n -notlike 'RAILWAY_*' -and $n -notin @('DATABASE_URL','DATABASE_CONNECTION_URI','NODE_ENV','NODE_OPTIONS')) { Set-Item -Path "env:$n" -Value ([string]$v.$n) }
}
$env:DATABASE_URL = (Get-Content (Join-Path $PSScriptRoot "..\..\..\tmp-pg-url.json") -Raw | ConvertFrom-Json).DATABASE_PUBLIC_URL
railway variables --service backend --environment production --kv 2>$null | ForEach-Object {
  $kv = $_ -split '=',2
  if ($kv[0] -like 'GOOGLE_CALENDAR*' -or $kv[0] -in @('ANTHROPIC_API_KEY','META_IG_TOKEN')) { Set-Item -Path "env:$($kv[0])" -Value $kv[1] }
}
$env:AI_SDR_RAUL_PHONE = '554599061907'
$env:LIVE_SEND = '1'
Set-Location (Join-Path $PSScriptRoot "..")
$ErrorActionPreference = 'Continue'
if ($OutFile) { & node $Script 2>&1 | ForEach-Object { "$_" } | Out-File -FilePath $OutFile -Encoding utf8 } else { & node $Script 2>&1 | ForEach-Object { "$_" } }
