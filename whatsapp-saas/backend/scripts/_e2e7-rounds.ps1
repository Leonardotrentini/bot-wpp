param([int]$Rounds = 5, [string]$Prefix = "tmp-e2e7-round")
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
for ($i = 1; $i -le $Rounds; $i++) {
  $log = Join-Path $root "$Prefix$i.log"
  & powershell -NoProfile -File (Join-Path $PSScriptRoot "_run-with-env.ps1") -Script "scripts/_e2e-sdr-v2-agenda.js" -OutFile $log | Out-Null
  $js = Join-Path $root "tmp-e2e-sdr-v2-agenda.json"
  if (Test-Path $js) { Copy-Item $js (Join-Path $root "$Prefix$i.json") -Force }
  Add-Content (Join-Path $root "$Prefix-progress.txt") "round $i done $(Get-Date -Format HH:mm:ss)"
}
Add-Content (Join-Path $root "$Prefix-progress.txt") "ALL DONE"
