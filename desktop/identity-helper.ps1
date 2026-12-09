param(
  [Parameter(Mandatory = $true)][string]$OutputFile
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class CrossDeskIdentityWindow {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Write-Result($ok, $deviceId, $password, $errorMessage) {
  $payload = [ordered]@{
    ok = [bool]$ok
    deviceId = [string]$deviceId
    password = [string]$password
    error = [string]$errorMessage
  }
  $payload | ConvertTo-Json -Compress | Set-Content -LiteralPath $OutputFile -Encoding UTF8
}

function Read-ClipboardText([string]$marker) {
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 100
    $value = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if ($null -ne $value) {
      $value = $value.Trim()
      if ($value.Length -gt 0 -and $value -ne $marker) { return $value }
    }
  }
  return ''
}

function Click-Copy([int]$x, [int]$y, [string]$marker) {
  Set-Clipboard -Value $marker -ErrorAction SilentlyContinue
  [CrossDeskIdentityWindow]::SetCursorPos($x, $y) | Out-Null
  [CrossDeskIdentityWindow]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [CrossDeskIdentityWindow]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  return (Read-ClipboardText $marker)
}

try {
  $handle = [CrossDeskIdentityWindow]::FindWindow('Window Class', 'CrossDesk')
  if ($handle -eq [IntPtr]::Zero) {
    Write-Result $false '' '' 'CrossDesk is not running'
    exit 0
  }

  [CrossDeskIdentityWindow]::ShowWindow($handle, 9) | Out-Null
  [CrossDeskIdentityWindow]::SetWindowPos($handle, [IntPtr](-1), 200, 100, 656, 511, 0x0040) | Out-Null
  [CrossDeskIdentityWindow]::SetForegroundWindow($handle) | Out-Null
  Start-Sleep -Milliseconds 500

  $rect = New-Object CrossDeskIdentityWindow+RECT
  [CrossDeskIdentityWindow]::GetWindowRect($handle, [ref]$rect) | Out-Null

  $deviceId = Click-Copy ($rect.Left + 260) ($rect.Top + 180) '__CROSSDESK_ID__'
  $password = Click-Copy ($rect.Left + 260) ($rect.Top + 244) '__CROSSDESK_PASSWORD__'

  if ($deviceId -notmatch '^\d{9}$' -or $password.Length -eq 0) {
    Write-Result $false $deviceId $password 'Unable to read CrossDesk credentials'
    exit 0
  }
  Write-Result $true $deviceId $password ''
} catch {
  Write-Result $false '' '' $_.Exception.Message
}
