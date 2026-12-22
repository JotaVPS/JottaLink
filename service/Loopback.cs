// Graba lo que suena en la PC (WASAPI loopback) y lo escribe crudo en la salida estándar.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class Loopback
{
    public static void Run()
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice device;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 0, out device));
        object o;
        Guid iid = typeof(IAudioClient).GUID;
        Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out o));
        var client = (IAudioClient)o;
        IntPtr format;
        Marshal.ThrowExceptionForHR(client.GetMixFormat(out format));
        int channels = Marshal.ReadInt16(format, 2), rate = Marshal.ReadInt32(format, 4), block = Marshal.ReadInt16(format, 12);
        // El formato de mezcla de Windows siempre es coma flotante de 32 bits.
        Marshal.ThrowExceptionForHR(client.Initialize(0, 0x00020000, 2000000, 0, format, IntPtr.Zero));
        Guid captureId = typeof(IAudioCaptureClient).GUID;
        object c;
        Marshal.ThrowExceptionForHR(client.GetService(ref captureId, out c));
        var capture = (IAudioCaptureClient)c;

        Stream output = Console.OpenStandardOutput();
        var head = System.Text.Encoding.ASCII.GetBytes(rate + " " + channels + "\n");
        output.Write(head, 0, head.Length);
        output.Flush();
        Marshal.ThrowExceptionForHR(client.Start());

        var buffer = new byte[rate * block];
        var silence = new byte[rate / 100 * block];
        var clock = System.Diagnostics.Stopwatch.StartNew();
        long written = 0; // muestras entregadas: sirve para rellenar con silencio cuando no suena nada
        while (true)
        {
            int next;
            Marshal.ThrowExceptionForHR(capture.GetNextPacketSize(out next));
            if (next == 0)
            {
                while (clock.ElapsedMilliseconds * rate / 1000 - written > rate / 20)
                {
                    output.Write(silence, 0, silence.Length);
                    written += rate / 100;
                }
                output.Flush();
                Thread.Sleep(5);
                continue;
            }
            IntPtr data;
            int frames, flags;
            long p, q;
            Marshal.ThrowExceptionForHR(capture.GetBuffer(out data, out frames, out flags, out p, out q));
            int bytes = Math.Min(frames * block, buffer.Length);
            if ((flags & 2) != 0) Array.Clear(buffer, 0, bytes);
            else Marshal.Copy(data, buffer, 0, bytes);
            capture.ReleaseBuffer(frames);
            output.Write(buffer, 0, bytes);
            written += frames;
        }
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int context, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int mode, int flags, long duration, long period, IntPtr format, IntPtr session);
        [PreserveSig] int GetBufferSize(out int frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out int frames);
        [PreserveSig] int IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long def, out long min);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    }
    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out int frames, out int flags, out long devicePosition, out long counterPosition);
        [PreserveSig] int ReleaseBuffer(int frames);
        [PreserveSig] int GetNextPacketSize(out int frames);
    }
}
