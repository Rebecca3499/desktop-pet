param([int]$Left, [int]$Top, [int]$Width, [int]$Height)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class PetMouseProbe {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput {
        public int X, Y; public uint Data, Flags, Time; public IntPtr Extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public MouseInput Mouse; }
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);

    static long TopWindow() {
        Point point;
        if (!GetCursorPos(out point)) return 0;
        var hwnd = WindowFromPoint(point);
        return GetAncestor(hwnd, 2).ToInt64();
    }

    static bool SendButton(params uint[] flags) {
        var events = new Input[flags.Length];
        for (var index = 0; index < flags.Length; index++) events[index].Mouse.Flags = flags[index];
        return SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) == events.Length;
    }

    static bool Move(int x, int y) {
        int left = GetSystemMetrics(76), top = GetSystemMetrics(77);
        int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
        if (width < 1 || height < 1) return false;
        var input = new Input();
        input.Mouse.Flags = 0xC001;
        input.Mouse.X = (int)((x - left + 0.5) * 65536 / width);
        input.Mouse.Y = (int)((y - top + 0.5) * 65536 / height);
        return SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) == 1;
    }

    static void Serve(Form form) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        bool held = false;
        try {
            string line;
            while ((line = Console.ReadLine()) != null) {
                var parts = line.Split(' ');
                string id = parts[0];
                string command = parts[1];
                string result = "ok";
                if (command == "quit") break;
                if (command == "move") {
                    if (!Move(int.Parse(parts[2]), int.Parse(parts[3]))) result = "error:move";
                } else if (command == "top") {
                    result = TopWindow().ToString();
                } else if (command == "position") {
                    Point point;
                    GetCursorPos(out point);
                    result = point.X + "," + point.Y;
                } else if (command == "describe") {
                    Rect rect;
                    var window = new IntPtr(long.Parse(parts[2]));
                    GetWindowRect(window, out rect);
                    result = rect.Left + "," + rect.Top + "," + rect.Right + "," + rect.Bottom;
                } else if (command == "up") {
                    if (!held || !SendButton(0x4)) result = "error:up";
                    else held = false;
                } else if (TopWindow() != long.Parse(parts[2])) {
                    result = "error:wrong-window:" + TopWindow();
                } else if (command == "left") {
                    if (!SendButton(0x2, 0x4)) result = "error:left";
                } else if (command == "right") {
                    if (!SendButton(0x8, 0x10)) result = "error:right";
                } else if (command == "down") {
                    if (!SendButton(0x2)) result = "error:down";
                    else held = true;
                }
                Console.WriteLine("reply " + id + " " + result);
            }
        } finally {
            if (held) SendButton(0x4);
            form.BeginInvoke((Action)(() => form.Close()));
        }
    }

    public static void Run(int left, int top, int width, int height) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        using (var form = new Form()) {
            form.Text = "Desktop Pet mouse test receiver";
            form.StartPosition = FormStartPosition.Manual;
            form.FormBorderStyle = FormBorderStyle.None;
            form.AutoScaleMode = AutoScaleMode.None;
            form.Bounds = new Rectangle(left, top, width, height);
            form.TopMost = true;
            form.BackColor = Color.LightSteelBlue;
            form.Paint += (sender, args) => args.Graphics.DrawString(form.Text, form.Font, Brushes.Black, 12, 12);
            form.MouseDown += (sender, args) => Console.WriteLine("received " + args.Button);
            form.Shown += (sender, args) => {
                Console.WriteLine("ready " + form.Handle.ToInt64());
                var input = new Thread(() => Serve(form));
                input.IsBackground = true;
                input.Start();
            };
            Application.Run(form);
        }
    }
}
'@
[PetMouseProbe]::Run($Left, $Top, $Width, $Height)
