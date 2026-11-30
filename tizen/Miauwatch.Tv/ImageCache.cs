using System;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Miauwatch.Tv
{
    /// <summary>Downloads images into the app's data folder once; later uses read the file.</summary>
    sealed class ImageCache
    {
        static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        static readonly SemaphoreSlim Downloads = new SemaphoreSlim(6);
        // A backdrop is a few hundred KB; anything this big isn't an image we want in memory.
        const long MaxBytes = 16 * 1024 * 1024;
        static readonly TimeSpan BodyTimeout = TimeSpan.FromSeconds(60);

        readonly string _dir;
        readonly Action<string> _log;

        public ImageCache(string dataDir, Action<string> log)
        {
            _dir = Path.Combine(dataDir, "images");
            Directory.CreateDirectory(_dir);
            _log = log;
        }

        /// <summary>The image's local path, or null if it couldn't be downloaded.</summary>
        public Task<string> Get(string uri)
        {
            var path = Path.Combine(_dir, Hash(uri));
            if (File.Exists(path)) return Task.FromResult(path);
            return Task.Run(async () =>
            {
                await Downloads.WaitAsync();
                var temp = path + "." + Guid.NewGuid().ToString("N") + ".part";
                try
                {
                    if (File.Exists(path)) return path;
                    await Download(uri, temp);
                    try
                    {
                        File.Move(temp, path);
                    }
                    catch (IOException) when (File.Exists(path))
                    {
                        // Another download of the same image published it first.
                    }
                    return path;
                }
                catch (Exception e)
                {
                    _log("image failed " + uri + ": " + e.GetBaseException().Message);
                    return null;
                }
                finally
                {
                    // Gone once published; left behind by a failed write or move otherwise.
                    TryDelete(temp);
                    Downloads.Release();
                }
            });
        }

        /// <summary>Drops a cached file the decoder rejected, so the next Get downloads it again.</summary>
        public void Forget(string path) => TryDelete(path);

        // Streamed to the file, up to MaxBytes, with a deadline for the body too (HttpClient's
        // Timeout ends with the headers here).
        static async Task Download(string uri, string temp)
        {
            using (var deadline = new CancellationTokenSource(BodyTimeout))
            using (var response = await Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, deadline.Token))
            {
                response.EnsureSuccessStatusCode();
                if (response.Content.Headers.ContentLength > MaxBytes) throw new IOException("over " + MaxBytes + " bytes");
                using (var body = await response.Content.ReadAsStreamAsync())
                using (var file = File.Create(temp))
                {
                    var buffer = new byte[81920];
                    long total = 0;
                    int read;
                    while ((read = await body.ReadAsync(buffer, 0, buffer.Length, deadline.Token)) > 0)
                    {
                        total += read;
                        if (total > MaxBytes) throw new IOException("over " + MaxBytes + " bytes");
                        await file.WriteAsync(buffer, 0, read, deadline.Token);
                    }
                }
            }
        }

        static void TryDelete(string path)
        {
            try
            {
                File.Delete(path);
            }
            catch (IOException)
            {
            }
            catch (UnauthorizedAccessException)
            {
            }
        }

        public static string Hash(string text)
        {
            using (var sha = SHA1.Create())
            {
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").Substring(0, 20);
            }
        }
    }
}
