import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { root } from "./app.mjs";

const execute = promisify(execFile);

// The Tauri confirmation is a native Windows dialog. Restrict discovery to
// the single test executable and validate both title and body before acting.
export async function nativeConfirm({ title, message, button }) {
  try {
    const { stdout } = await execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        String.raw`
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
        Add-Type @"
          using System;
          using System.Collections.Generic;
          using System.Runtime.InteropServices;
          using System.Text;
          public static class TestWindows {
            delegate bool Callback(IntPtr window, IntPtr context);
            [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr context);
            [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
            [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
            [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
            [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
            [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int length);
            [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
            public static IntPtr[] ForProcess(uint process) {
              var handles = new List<IntPtr>();
              EnumWindows((window, _) => {
                uint owner;
                GetWindowThreadProcessId(window, out owner);
                if (owner == process) handles.Add(window);
                return true;
              }, IntPtr.Zero);
              return handles.ToArray();
            }
            public static bool ClickButton(IntPtr dialog, IntPtr button, uint process) {
              var name = new StringBuilder(64);
              uint owner;
              GetWindowThreadProcessId(button, out owner);
              return owner == process && IsChild(dialog, button) && IsWindowEnabled(button) &&
                GetClassName(button, name, name.Capacity) > 0 && name.ToString() == "Button" &&
                PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK
            }
          }
"@
        $apps = @(Get-Process -Name eagleclone | Where-Object Path -eq $env:E2E_TABS_EXE)
        if ($apps.Count -ne 1) { throw 'Expected exactly one test executable' }
        $seen = [Collections.Generic.HashSet[string]]::new()
        for ($attempt = 0; $attempt -lt 60; $attempt++) {
          foreach ($handle in [TestWindows]::ForProcess($apps[0].Id)) {
            $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
            if (!$window) { continue }
            $name = $window.Current.Name
            [void]$seen.Add($name + ' [' + $window.Current.ClassName + ']')
            if ($name -ne $env:E2E_TABS_TITLE) { continue }
            $contents = $window.FindAll([Windows.Automation.TreeScope]::Descendants,
              [Windows.Automation.Condition]::TrueCondition)
            $names = @($contents | ForEach-Object { $_.Current.Name })
            if (!($names -match $env:E2E_TABS_MESSAGE)) {
              throw ('Unexpected confirmation: ' + ($names -join ' | '))
            }
            if ($env:E2E_TABS_BUTTON) {
              $buttons = @($contents | Where-Object {
                ($_.Current.Name -replace '&','').Trim() -match $env:E2E_TABS_BUTTON
              })
              if ($buttons.Count -ne 1) { throw ('Unexpected buttons: ' + ($names -join ' | ')) }
              $buttonHandle = [IntPtr]$buttons[0].Current.NativeWindowHandle
              if (![TestWindows]::ClickButton($handle, $buttonHandle, $apps[0].Id)) {
                throw ('Matched control is not an enabled native button in the test dialog: ' + $buttons[0].Current.Name)
              }
              for ($closed = 0; ($closed -lt 80) -and [TestWindows]::IsWindow($handle); $closed++) {
                Start-Sleep -Milliseconds 25
              }
              if ([TestWindows]::IsWindow($handle)) { throw 'Invoked confirmation did not close' }
            }
            Write-Output ("HWND=$handle | " + ($names -join ' | '))
            exit 0
          }
          Start-Sleep -Milliseconds 150
        }
        if ($env:E2E_TABS_BUTTON) {
          throw ('Native confirmation did not appear. Process windows: ' + ($seen -join ' | '))
        }
      `,
      ],
      {
        windowsHide: true,
        timeout: 15000,
        env: {
          ...process.env,
          E2E_TABS_EXE: join(root, "target/debug/eagleclone.exe"),
          E2E_TABS_TITLE: title,
          E2E_TABS_MESSAGE: message.source,
          E2E_TABS_BUTTON: button?.source ?? "",
        },
      },
    );
    return stdout.trim();
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, {
      cause: error.code,
    });
  }
}
