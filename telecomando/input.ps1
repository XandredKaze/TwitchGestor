# Telecomando: muove mouse e tastiera di Windows (SendInput). Legge un comando per riga da pc.mjs:
#   M dx dy | B left|right|middle 1|0 | W delta | T testo-in-base64 | K vk [vk dei tasti tenuti giù...]
$src = @'
using System;
using System.Runtime.InteropServices;
public static class Inp {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  static void Send(params INPUT[] x) { SendInput((uint)x.Length, x, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT M(int dx, int dy, int data, uint flags) { var i = new INPUT { type = 0 }; i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = unchecked((uint)data), dwFlags = flags }; return i; }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags }; return i; }
  // frecce, Canc, Home, Fine, Pag: tasti "estesi"
  static uint Ext(int vk) { return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B ? 1u : 0u; }
  public static void Move(int dx, int dy) { Send(M(dx, dy, 0, 0x0001)); }
  public static void Button(string b, bool down) {
    uint f = b == "right" ? (down ? 0x0008u : 0x0010u) : b == "middle" ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u);
    Send(M(0, 0, 0, f));
  }
  public static void Wheel(int delta) { Send(M(0, 0, delta, 0x0800)); }
  public static void Text(string s) {
    foreach (char c in s) {
      if (c == '\n') { Key(0x0D, new int[0]); continue; }
      Send(K(0, c, 0x0004), K(0, c, 0x0004 | 0x0002)); // KEYEVENTF_UNICODE: qualunque lettera, anche accentate ed emoji
    }
  }
  public static void Key(int vk, int[] mods) {
    foreach (var m in mods) Send(K((ushort)m, 0, Ext(m)));
    Send(K((ushort)vk, 0, Ext(vk)), K((ushort)vk, 0, Ext(vk) | 0x0002));
    for (int j = mods.Length - 1; j >= 0; j--) Send(K((ushort)mods[j], 0, Ext(mods[j]) | 0x0002));
  }
}
'@
Add-Type -TypeDefinition $src
$in = [Console]::In
while ($null -ne ($line = $in.ReadLine())) {
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'M' { [Inp]::Move([int]$p[1], [int]$p[2]) }
      'B' { [Inp]::Button($p[1], $p[2] -eq '1') }
      'W' { [Inp]::Wheel([int]$p[1]) }
      'T' { [Inp]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
      'K' { [Inp]::Key([int]$p[1], [int[]]@($p | Select-Object -Skip 2 | Where-Object { $_ })) }
      'P' { [Console]::Out.WriteLine('pong') }
    }
  } catch { }
}
