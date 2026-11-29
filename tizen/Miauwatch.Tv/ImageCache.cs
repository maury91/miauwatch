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
                try
                {
                    if (File.Exists(path)) return path;
                    var bytes = await Http.GetByteArrayAsync(uri);
                    var temp = path + "." + Guid.NewGuid().ToString("N") + ".part";
                    File.WriteAllBytes(temp, bytes);
                    try
                    {
                        File.Move(temp, path);
                    }
                    catch (IOException) when (File.Exists(path))
                    {
                        // Another download of the same image published it first.
                        File.Delete(temp);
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
                    Downloads.Release();
                }
            });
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
