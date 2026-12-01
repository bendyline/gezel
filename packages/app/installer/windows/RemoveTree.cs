// Uninstaller-only removal of one tree the installer itself wrote. Like the
// ACL repair, every entry is opened relative to its parent's pinned handle and
// deleted through the handle that was checked, so a link is removed as a link
// and nothing outside the tree can be reached, whatever is swapped meanwhile.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Gezel.Installer
{
    public static class RemoveTree
    {
        const uint ReadAttributes = 0x80, Synchronize = 0x100000;
        const int NameNotFound = unchecked((int)0xC0000034), PathNotFound = unchecked((int)0xC000003A);
        const int FileDispositionInformationEx = 64;
        // Delete, with POSIX semantics (the name is gone when this handle
        // closes, so a scanner still reading a file cannot keep its folder
        // from being empty), and read-only files included.
        const uint DeleteNow = 0x1 | 0x2 | 0x10;

        [DllImport("ntdll.dll")]
        static extern int NtSetInformationFile(SafeFileHandle handle, out ResetTreeAcl.IoStatus status,
            ref uint information, uint length, int infoClass);

        public sealed class Result
        {
            public int Removed;
            // What could not be removed, and why. Removal is best effort: a
            // daemon still running from the tree holds its native addons.
            public readonly List<string> Left = new List<string>();

            internal void Leave(string display, string reason) { Left.Add(display + ": " + reason); }
            internal void Leave(string display, int status)
            {
                Leave(display, new Win32Exception((int)ResetTreeAcl.DosError(status)).Message);
            }
        }

        static void Remove(SafeFileHandle parent, string name, bool listedAsDirectory, string display,
            int depth, Action<string, string> observe, Result result)
        {
            if (depth > 512)
            {
                result.Leave(display, "directory nesting limit exceeded");
                return;
            }
            SafeFileHandle handle;
            int opened = ResetTreeAcl.TryOpen(parent.DangerousGetHandle(), name, false,
                ReadAttributes | Synchronize | ResetTreeAcl.Delete |
                (listedAsDirectory ? ResetTreeAcl.ListOrRead : 0), out handle);
            if (opened == NameNotFound || opened == PathNotFound) return;
            if (opened < 0)
            {
                result.Leave(display, opened);
                return;
            }
            using (handle)
            {
                if (observe != null) observe("opened", display);
                ResetTreeAcl.FileInfo info;
                if (!ResetTreeAcl.GetFileInformationByHandle(handle, out info))
                {
                    result.Leave(display, new Win32Exception(Marshal.GetLastWin32Error()).Message);
                    return;
                }
                bool directory = (info.Attributes & ResetTreeAcl.Directory) != 0 &&
                    (info.Attributes & ResetTreeAcl.ReparsePoint) == 0;
                if (directory)
                {
                    // Replaced by a directory since it was listed, so this
                    // handle cannot list it. Not worth chasing.
                    if (!listedAsDirectory)
                    {
                        result.Leave(display, "changed while it was being removed");
                        return;
                    }
                    if (!RemoveContents(handle, display, depth, observe, result)) return;
                }
                ResetTreeAcl.IoStatus status;
                uint disposition = DeleteNow;
                int deleted = NtSetInformationFile(handle, out status, ref disposition, sizeof(uint),
                    FileDispositionInformationEx);
                if (deleted < 0) result.Leave(display, deleted);
                else result.Removed++;
            }
        }

        // False when the tree must be left as it is.
        static bool RemoveContents(SafeFileHandle handle, string display, int depth,
            Action<string, string> observe, Result result)
        {
            // Listed in full first: a listing is not walked while it empties.
            List<ResetTreeAcl.Entry> entries;
            try { entries = new List<ResetTreeAcl.Entry>(ResetTreeAcl.Entries(handle, display)); }
            catch (Exception error)
            {
                result.Leave(display, error.Message);
                return false;
            }
            if (depth == 0)
            {
                // The sentinel says a complete extraction is here, so it goes
                // first, and a tree that keeps it keeps everything.
                int at = entries.FindIndex(entry => entry.Name == ResetTreeAcl.SentinelName);
                if (at >= 0)
                {
                    ResetTreeAcl.Entry sentinel = entries[at];
                    entries.RemoveAt(at);
                    int before = result.Left.Count;
                    Remove(handle, sentinel.Name, sentinel.Directory, display + "\\" + sentinel.Name,
                        depth + 1, observe, result);
                    if (result.Left.Count != before) return false;
                }
            }
            foreach (ResetTreeAcl.Entry entry in entries)
                Remove(handle, entry.Name, entry.Directory, display + "\\" + entry.Name, depth + 1,
                    observe, result);
            return true;
        }

        // Removes root\child and everything in it. The root is never removed.
        public static Result Run(string root, string child, Action<string, string> observe)
        {
            string full = ResetTreeAcl.LocalDirectory(root);
            if (string.IsNullOrEmpty(child) || child == "." || child == ".." ||
                child.IndexOfAny(new[] { '\\', '/', ':', '\0' }) >= 0)
                throw new ArgumentException("A single directory name is required");
            var result = new Result();
            SafeFileHandle handle;
            int opened = ResetTreeAcl.TryOpen(IntPtr.Zero, "\\??\\" + full, true,
                ReadAttributes | Synchronize | ResetTreeAcl.ListOrRead, out handle);
            if (opened == NameNotFound || opened == PathNotFound) return result;
            ResetTreeAcl.Check(opened, "Cannot pin " + full);
            using (handle)
            {
                // The open refuses a link in any parent of the root but opens
                // the root itself as a link when it is one.
                ResetTreeAcl.FileInfo info;
                if (!ResetTreeAcl.GetFileInformationByHandle(handle, out info))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), full);
                if ((info.Attributes & ResetTreeAcl.Directory) == 0 ||
                    (info.Attributes & ResetTreeAcl.ReparsePoint) != 0)
                    throw new IOException("Root must be a real directory");
                Remove(handle, child, true, full + "\\" + child, 0, observe, result);
            }
            return result;
        }
    }
}
