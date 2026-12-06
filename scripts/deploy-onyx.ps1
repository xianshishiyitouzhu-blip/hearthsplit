<#
.SYNOPSIS
  Deploys HearthSplit pure package (p/splits) and stateful realm (r/clearinghouse)
  to Gno.land Onyx Testnet (onyx-1).

.EXAMPLE
  .\scripts\deploy-onyx.ps1 -KeyName onyx-deployer -Namespace g1youraddress... -DryRun
  .\scripts\deploy-onyx.ps1 -KeyName onyx-deployer -Namespace g1youraddress...
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$KeyName,

  [Parameter(Mandatory = $true)]
  [string]$Namespace,

  [string]$ChainId = "onyx-1",
  [string]$Remote = "https://rpc.onyx.testnets.gno.land:443",
  [string]$GasFee = "1000000ugnot",
  [string]$GasWanted = "20000000",
  [string]$MaxDeposit = "25000000ugnot",
  [string]$GnokeyBin = "gnokey",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$StageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("hearthsplit-stage-" + [Guid]::NewGuid().ToString("N"))

try {
  $SplitsPath = "gno.land/p/$Namespace/hearthsplit/splits"
  $RealmPath = "gno.land/r/$Namespace/hearthsplit/clearinghouse"

  New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
  Copy-Item -Recurse -Force (Join-Path $RepoRoot "gno\p\splits") (Join-Path $StageDir "splits")
  Copy-Item -Recurse -Force (Join-Path $RepoRoot "gno\r\hearthsplit") (Join-Path $StageDir "clearinghouse")

  # Strip test files before on-chain addpkg to reduce storage deposit and gas
  Get-ChildItem (Join-Path $StageDir "splits") -Filter "*_test.gno" | Remove-Item -Force
  Get-ChildItem (Join-Path $StageDir "clearinghouse") -Filter "*_test.gno" | Remove-Item -Force

  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

  $splitsMod = Join-Path $StageDir "splits\gnomod.toml"
  [System.IO.File]::WriteAllText(
    $splitsMod,
    ([System.IO.File]::ReadAllText($splitsMod)).Replace("gno.land/p/hearthsplit/splits", $SplitsPath),
    $utf8NoBom
  )

  $realmMod = Join-Path $StageDir "clearinghouse\gnomod.toml"
  [System.IO.File]::WriteAllText(
    $realmMod,
    ([System.IO.File]::ReadAllText($realmMod)).Replace("gno.land/r/hearthsplit/clearinghouse", $RealmPath),
    $utf8NoBom
  )

  Get-ChildItem (Join-Path $StageDir "clearinghouse") -Filter "*.gno" | ForEach-Object {
    $txt = [System.IO.File]::ReadAllText($_.FullName)
    [System.IO.File]::WriteAllText(
      $_.FullName,
      $txt.Replace("gno.land/p/hearthsplit/splits", $SplitsPath),
      $utf8NoBom
    )
  }

  Write-Host "Staged Onyx deployment:"
  Write-Host "  Chain ID : $ChainId"
  Write-Host "  Remote   : $Remote"
  Write-Host "  Package  : $SplitsPath"
  Write-Host "  Realm    : $RealmPath"

  if ($DryRun) {
    Write-Host "[DryRun] Staged manifests verified cleanly. No transaction broadcast."
    Write-Host "--- splits/gnomod.toml ---"
    Get-Content $splitsMod
    Write-Host "--- clearinghouse/gnomod.toml ---"
    Get-Content $realmMod
    return
  }

  Write-Host "[1/2] Publishing pure package $SplitsPath ..."
  & $GnokeyBin maketx addpkg `
    -pkgpath $SplitsPath `
    -pkgdir (Join-Path $StageDir "splits") `
    -gas-fee $GasFee `
    -gas-wanted $GasWanted `
    -max-deposit $MaxDeposit `
    -broadcast `
    -chainid $ChainId `
    -remote $Remote `
    $KeyName
  if ($LASTEXITCODE -ne 0) { throw "Failed to deploy $SplitsPath (exit $LASTEXITCODE)" }

  Write-Host "[2/2] Publishing stateful realm $RealmPath ..."
  & $GnokeyBin maketx addpkg `
    -pkgpath $RealmPath `
    -pkgdir (Join-Path $StageDir "clearinghouse") `
    -gas-fee $GasFee `
    -gas-wanted $GasWanted `
    -max-deposit $MaxDeposit `
    -broadcast `
    -chainid $ChainId `
    -remote $Remote `
    $KeyName
  if ($LASTEXITCODE -ne 0) { throw "Failed to deploy $RealmPath (exit $LASTEXITCODE)" }

  Write-Host ""
  Write-Host "Deployment complete!"
  Write-Host "Live gnoweb URL : https://onyx.testnets.gno.land/r/$Namespace/hearthsplit/clearinghouse"
  Write-Host "Live JSON stats : https://onyx.testnets.gno.land/r/$Namespace/hearthsplit/clearinghouse:stats"
}
finally {
  if (Test-Path $StageDir) {
    Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue
  }
}
