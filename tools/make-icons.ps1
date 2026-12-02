# Generates the VoiceFlow Studio icon set without any external dependencies.
# Usage: powershell -ExecutionPolicy Bypass -File tools/make-icons.ps1
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'icons'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

foreach ($size in @(16, 32, 48, 128)) {
  $bitmap = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.Clear([System.Drawing.Color]::Transparent)

  $pad = [Math]::Max(1.0, $size * 0.03)
  $radius = [Math]::Max(2.0, $size * 0.24)

  $background = New-RoundedPath $pad $pad ($size - 2 * $pad) ($size - 2 * $pad) $radius
  $gradient = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($size, $size)),
    [System.Drawing.Color]::FromArgb(255, 109, 75, 255),
    [System.Drawing.Color]::FromArgb(255, 33, 212, 180)
  )
  $graphics.FillPath($gradient, $background)

  $white = [System.Drawing.Color]::FromArgb(242, 255, 255, 255)

  # Microphone capsule.
  $micW = $size * 0.24
  $micX = ($size - $micW) / 2
  $micY = $size * 0.20
  $micH = $size * 0.36
  $micPath = New-RoundedPath $micX $micY $micW $micH ($micW / 2)
  $micBrush = New-Object System.Drawing.SolidBrush($white)
  $graphics.FillPath($micBrush, $micPath)

  # Cradle arc.
  $penWidth = [Math]::Max(1.1, $size * 0.060)
  $pen = New-Object System.Drawing.Pen($white, $penWidth)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $arcX = $size * 0.28
  $arcY = $size * 0.35
  $arcW = $size * 0.44
  $arcH = $size * 0.30
  $graphics.DrawArc($pen, $arcX, $arcY, $arcW, $arcH, 0, 180)

  # Stem and base.
  $stemTop = $size * 0.65
  $stemBottom = $size * 0.82
  $graphics.DrawLine($pen, $size / 2, $stemTop, $size / 2, $stemBottom)
  $baseY = $stemBottom
  $graphics.DrawLine($pen, $size * 0.35, $baseY, $size * 0.65, $baseY)

  # Small waveform accents on both sides for the larger icons.
  if ($size -ge 48) {
    $barW = [Math]::Max(1.0, $size * 0.045)
    $barBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(150, 255, 255, 255))
    $heights = @(0.10, 0.16, 0.10)
    $leftX = $size * 0.15
    $rightX = $size * 0.79
    for ($i = 0; $i -lt 3; $i++) {
      $h = $size * $heights[$i]
      $y = ($size - $h) / 2
      $graphics.FillRectangle($barBrush, $leftX + $i * ($barW * 2.1), $y, $barW, $h)
      $graphics.FillRectangle($barBrush, $rightX - $i * ($barW * 2.1), $y, $barW, $h)
    }
    $barBrush.Dispose()
  }

  $path = Join-Path $outDir ("icon{0}.png" -f $size)
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)

  $pen.Dispose()
  $micBrush.Dispose()
  $gradient.Dispose()
  $background.Dispose()
  $micPath.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()

  Write-Host "Created $path"
}
