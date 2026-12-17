/**
 * Entrena pesos de evaluación por imitación de la IA actual.
 *
 * Uso:
 *   npm run entrenar-imitacion -- --max-ejemplos 30 --salida pesos-imitacion.json
 *
 * Carga los módulos TypeScript con la API SSR de Vite (ya es dependencia de
 * desarrollo del proyecto) para no añadir un runtime extra.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const raiz = fileURLToPath(new URL('..', import.meta.url));

function opcion(nombre, defecto) {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return defecto;
}

function numero(nombre, defecto) {
  const valor = Number(opcion(nombre, String(defecto)));
  return Number.isFinite(valor) ? valor : defecto;
}

const partidas = Math.max(1, Math.floor(numero('partidas', 1)));
const maxSeries = Math.max(1, Math.floor(numero('max-series', 4)));
const maxEjemplos = Math.max(1, Math.floor(numero('max-ejemplos', 30)));
const profundidad = Math.max(1, Math.floor(numero('profundidad', 1)));
const limiteMs = Math.max(1, Math.floor(numero('limite-ms', 150)));
const ancho = Math.max(2, Math.floor(numero('ancho', 6)));
const maxAlternativas = Math.max(1, Math.floor(numero('max-alternativas', 6)));
const exploracion = Math.min(1, Math.max(0, numero('exploracion', 0.25)));
const semilla = Math.floor(numero('semilla', 1));
const epocas = Math.max(1, Math.floor(numero('epocas', 20)));
const tasa = Math.max(0, numero('tasa', 5));
const salida = opcion('salida', 'pesos-imitacion.json');

const server = await createServer({
  root: raiz,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true },
});

try {
  const imitacion = await server.ssrLoadModule('/src/imitacion.ts');
  const pesos = await server.ssrLoadModule('/src/pesos.ts');

  console.log(
    `Generando hasta ${maxEjemplos} ejemplos por autojuego ` +
      `(semilla ${semilla}, profundidad ${profundidad}, ${limiteMs} ms)...`,
  );
  const ejemplos = imitacion.generarEjemplosAutojuego({
    partidas,
    maxSeries,
    maxEjemplos,
    exploracion,
    semilla,
    profundidadExperta: profundidad,
    maxAlternativas,
    opcionesIA: {
      limiteMs,
      ancho,
      buscarMates: false,
      prevenirMate: false,
    },
  });

  if (ejemplos.length === 0) {
    throw new Error('No se generó ningún ejemplo de imitación');
  }

  const resultado = imitacion.entrenarPesosImitacion(ejemplos, {
    epocas,
    tasaAprendizaje: tasa,
    semilla,
  });

  writeFileSync(salida, `${pesos.pesosAJSON(resultado.pesos)}\n`, 'utf8');

  const porcentaje = valor => `${(valor * 100).toFixed(1)}%`;
  console.log(`Ejemplos: ${resultado.ejemplos} (${resultado.pares} pares)`);
  console.log(
    `Precisión: ${porcentaje(resultado.precisionInicial)} -> ${porcentaje(resultado.precisionFinal)}`,
  );
  console.log(
    `Pérdida: ${resultado.perdidaInicial.toFixed(4)} -> ${resultado.perdidaFinal.toFixed(4)}`,
  );
  console.log(`Pesos guardados en ${salida}`);
} finally {
  await server.close();
}
