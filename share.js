// Traer archivos de Descargas al celu. La lista pide la llave; la descarga usa un permiso temporal
// en la dirección, porque el descargador de Android no puede mandar la llave.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const tickets = new Map(); // token -> { file, until }

function list(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && !/^desktop\.ini$|\.(tmp|crdownload|part)$/i.test(d.name))
      .map((d) => {
        const s = fs.statSync(path.join(dir, d.name));
        return { name: d.name, size: s.size, time: s.mtimeMs };
      })
      .sort((a, b) => b.time - a.time)
      .slice(0, 80);
  } catch {
    return [];
  }
}

// Devuelve la dirección temporal (10 minutos) de un archivo de esa carpeta, o null.
function ticket(dir, name) {
  if (typeof name !== 'string' || path.basename(name) !== name) return null;
  const file = path.join(dir, name);
  try { if (!fs.statSync(file).isFile()) return null; } catch { return null; }
  for (const [t, v] of tickets) if (v.until < Date.now()) tickets.delete(t);
  const token = crypto.randomBytes(16).toString('hex');
  tickets.set(token, { file, until: Date.now() + 10 * 60 * 1000 });
  return `/dl/${token}`;
}

function send(token, res) {
  const t = tickets.get(token);
  if (!t || t.until < Date.now()) return res.writeHead(404).end();
  let size;
  try { size = fs.statSync(t.file).size; } catch { return res.writeHead(404).end(); }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': size,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(t.file))}`,
  });
  fs.createReadStream(t.file).on('error', () => res.destroy()).pipe(res);
}

module.exports = { list, ticket, send };
