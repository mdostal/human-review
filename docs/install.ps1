# Installs Human Review for this user, in your own folders, without administrator rights.
#
# Read it before you run it:
#   irm https://mdostal.github.io/human-review/install.ps1 -OutFile install.ps1
#   notepad install.ps1
#   powershell -ExecutionPolicy Bypass -File install.ps1
#
# What it does:
#   1. Downloads Human Review $HrVersion from its GitHub release and checks it against $HrSha256 below.
#   2. If there is no Node 22.18 or later, downloads Node $NodeVersion from nodejs.org and checks it against the
#      SHA-256 sum below, which is the one nodejs.org publishes.
#   3. Puts them in %USERPROFILE%\.human-review, with a human-review.cmd in its bin folder, which it adds to your PATH.
#   4. Runs `human-review start`, which opens the setup page in your browser. $env:HR_NO_START = 1 skips that.
# To remove it: delete %USERPROFILE%\.human-review and take its bin folder out of your PATH.
$ErrorActionPreference = "Stop"

$HrVersion = "0.4.0"
# Written by scripts/release.mjs. Empty means this version isn't released for the script yet.
$HrSha256 = "73d81adee00cb6193c6b4e15e41245f6f1cae0e67de879ff98159fe1e0bf9b31"
$NodeVersion = "24.18.1"
$NodeSums = @{
  "win-x64" = "ec56b84a7551893ab2324ebdfdc4ab974a63b4781162600b68a1293cc3e53765"
  "win-arm64" = "ffbc7d3e1baf6804f7431ff94f19b9a885a650568c93ea4ccb1bb0038f6af825"
}

$Prefix = if ($env:HR_PREFIX) { $env:HR_PREFIX } else { Join-Path $HOME ".human-review" }
$HrBase = if ($env:HR_BASE_URL) { $env:HR_BASE_URL } else { "https://github.com/mdostal/human-review/releases/download/v$HrVersion" }
$NodeBase = if ($env:NODE_BASE_URL) { $env:NODE_BASE_URL } else { "https://nodejs.org/dist/v$NodeVersion" }

function Fail($message) { Write-Error "human-review install: $message"; exit 1 }

# Downloads $url to $file and stops unless its SHA-256 is $sum.
function Fetch($url, $file, $sum) {
  try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file } catch { Fail "Couldn't download $url." }
  $got = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  if ($got -ne $sum) { Fail "The download from $url isn't the one this script expects (SHA-256 $got, not $sum). Nothing was installed." }
}

function GoodNode {
  $found = Get-Command node -ErrorAction SilentlyContinue
  if (-not $found) { return $null }
  & $found.Source -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>$null
  if ($LASTEXITCODE -eq 0) { return $found.Source } else { return $null }
}

if (-not $HrSha256) { Fail "This script has no checksum for Human Review $HrVersion yet. Install it by hand: https://mdostal.github.io/human-review/setup.html" }

$work = Join-Path ([IO.Path]::GetTempPath()) ("human-review-" + [Guid]::NewGuid())
New-Item -ItemType Directory $work | Out-Null
try {
  Write-Host "Downloading Human Review $HrVersion..."
  Fetch "$HrBase/human-review-$HrVersion.tar.gz" "$work\hr.tar.gz" $HrSha256
  $app = Join-Path $Prefix "app"
  New-Item -ItemType Directory -Force $app | Out-Null
  # tar comes with Windows 10 and later.
  tar -xzf "$work\hr.tar.gz" -C $work
  if ($LASTEXITCODE -ne 0) { Fail "Couldn't unpack Human Review." }
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $app $HrVersion)
  Move-Item "$work\human-review-$HrVersion" (Join-Path $app $HrVersion)

  $node = GoodNode
  if ($node) { Write-Host "Using your Node $(& $node -v)." }
  else {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win-arm64" } else { "win-x64" }
    Write-Host "Downloading Node $NodeVersion for $arch..."
    Fetch "$NodeBase/node-v$NodeVersion-$arch.zip" "$work\node.zip" $NodeSums[$arch]
    Expand-Archive "$work\node.zip" $work
    $nodes = Join-Path $Prefix "node"
    New-Item -ItemType Directory -Force $nodes | Out-Null
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $nodes $NodeVersion)
    Move-Item "$work\node-v$NodeVersion-$arch" (Join-Path $nodes $NodeVersion)
    $node = Join-Path $nodes "$NodeVersion\node.exe"
  }

  $bin = Join-Path $Prefix "bin"
  New-Item -ItemType Directory -Force $bin | Out-Null
  $cli = Join-Path $app "$HrVersion\src\cli.ts"
  Set-Content -Encoding ASCII (Join-Path $bin "human-review.cmd") "@`"$node`" `"$cli`" %*"
  $path = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not ($path -split ";" -contains $bin)) {
    [Environment]::SetEnvironmentVariable("Path", ($(if ($path) { "$path;" } else { "" }) + $bin), "User")
    Write-Host "Added $bin to your PATH. New terminals find human-review."
  }
  $env:Path = "$bin;$env:Path"
  Write-Host "Installed. The command is $bin\human-review.cmd."
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work
}

if ($env:HR_NO_START) { Write-Host "Next: human-review start"; exit 0 }
& (Join-Path $bin "human-review.cmd") start
