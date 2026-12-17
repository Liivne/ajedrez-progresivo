/**
 * Enfrenta dos modelos de evaluación jugando partidas de ajedrez progresivo.
 *
 * Uso:
 *   npm run enfrentar-pesos -- --a defecto --b pesos-imitacion.json --parejas 10
 *
 * Cada pareja parte de la misma apertura aleatoria y cruza los colores:
 * el modelo A juega con blancas en una partida y con negras en la otra.
 */
import { readFileSync } from 'node:fs';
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

function bandera(nombre) {
  return process.argv.includes(`--${nombre}`);
}

function numero(nombre, defecto) {
  const valor = Number(opcion(nombre, String(defecto)));
  return Number.isFinite(valor) ? valor : defecto;
}

const rutaA = opcion('a', 'defecto');
const rutaB = opcion('b', 'pesos-imitacion.json');
const parejas = Math.max(1, Math.floor(numero('parejas', 4)));
const profundidad = Math.max(1, Math.floor(numero('profundidad', 1)));
const limiteMs = Math.max(1, Math.floor(numero('limite-ms', 50)));
const limiteNodos = Math.max(0, Math.floor(numero('limite-nodos', 0)));
const ancho = Math.max(2, Math.floor(numero('ancho', 6)));
const prefijo = Math.max(0, Math.floor(numero('prefijo', 3)));
const maxSeries = Math.max(1, Math.floor(numero('max-series', 12)));
const buscarMates = bandera('buscar-mates');
const prevenirMate = bandera('prevenir-mate');
const semillaBase = Math.floor(numero('semilla', 1));
const verbose = bandera('verbose');

const server = await createServer({
  root: raiz,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false },
});

try {
  const ia = await server.ssrLoadModule('/src/ia.ts');
  const pesosMod = await server.ssrLoadModule('/src/pesos.ts');
  const progresivo = await server.ssrLoadModule('/src/progresivo.ts');
  const imitacion = await server.ssrLoadModule('/src/imitacion.ts');

  function cargarModelo(ruta) {
    if (ruta === 'defecto' || ruta === 'default' || ruta === '-') {
      return { nombre: 'defecto', pesos: pesosMod.PESOS_POR_DEFECTO };
    }
    const pesos = pesosMod.pesosDesdeJSON(readFileSync(ruta, 'utf8'));
    return { nombre: ruta, pesos };
  }

  const modeloA = cargarModelo(rutaA);
  const modeloB = cargarModelo(rutaB);

  const opcionesBase = {
    limiteMs,
    ...(limiteNodos > 0 ? { limiteNodos } : {}),
    ancho,
    buscarMates,
    prevenirMate,
    silenciarLogs: true,
  };

  function materialConvencional(estado) {
    const valores = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };
    let total = 0;
    for (const sq of estado.pos.board.occupied) {
      const pieza = estado.pos.board.get(sq);
      if (!pieza || pieza.role === 'king') continue;
      total += (pieza.color === 'white' ? 1 : -1) * valores[pieza.role];
    }
    return total;
  }

  function jugarPartida(estadoInicial, blancas, negras) {
    let estado = estadoInicial;
    let plies = 0;

    while (!estado.resultado && estado.serie <= maxSeries) {
      const modelo = estado.pos.turn === 'white' ? blancas : negras;
      const { jugada } = ia.elegirMejorJugada(estado, profundidad, true, {
        ...opcionesBase,
        pesos: modelo.pesos,
      });
      if (!jugada) break;
      estado = progresivo.jugar(estado, jugada, false);
      plies++;
      if (plies > 1000) break;
    }

    if (estado.resultado) {
      return {
        ganador: estado.resultado.ganador,
        motivo: estado.resultado.motivo,
        estado,
        plies,
      };
    }

    // Si se alcanzó el tope de series, se adjudica por material convencional.
    const material = materialConvencional(estado);
    const ganador = material >= 2 ? 'white' : material <= -2 ? 'black' : undefined;
    return { ganador, motivo: 'limite-series', estado, plies };
  }

  function estadoConPrefijo(semilla) {
    const aleatorio = imitacion.crearGeneradorAleatorio(semilla);
    let estado = progresivo.nuevaPartida();
    for (let i = 0; i < prefijo && !estado.resultado; i++) {
      const legales = ia.generarMovimientosLegales(estado);
      if (legales.length === 0) break;
      const jugada = legales[Math.floor(aleatorio() * legales.length)];
      estado = progresivo.jugar(estado, jugada, false);
    }
    return estado;
  }

  let victoriasA = 0;
  let victoriasB = 0;
  let tablas = 0;
  let pliesTotales = 0;
  let partidasJugadas = 0;
  const motivos = new Map();

  console.log(
    `Enfrentamiento: A=${modeloA.nombre} vs B=${modeloB.nombre} · ` +
      `${parejas * 2} partidas · profundidad ${profundidad} · ${limiteMs} ms · ` +
      `${limiteNodos > 0 ? `${limiteNodos} nodos · ` : ''}` +
      `ancho ${ancho} · prefijo ${prefijo} · max-series ${maxSeries} · semilla ${semillaBase}`,
  );
  console.log(
    `Mates: ${buscarMates ? 'sí' : 'no'} · prevención de mate: ${prevenirMate ? 'sí' : 'no'}`,
  );

  const inicio = performance.now();

  for (let i = 0; i < parejas; i++) {
    let semilla = semillaBase + i * 7919;
    let inicial = estadoConPrefijo(semilla);
    while (inicial.resultado) {
      semilla += 104_729;
      inicial = estadoConPrefijo(semilla);
    }

    const juegos = [
      { blancas: modeloA, negras: modeloB, colorA: 'white' },
      { blancas: modeloB, negras: modeloA, colorA: 'black' },
    ];

    for (const { blancas, negras, colorA } of juegos) {
      const res = jugarPartida(inicial, blancas, negras);
      partidasJugadas++;
      pliesTotales += res.plies;
      motivos.set(res.motivo, (motivos.get(res.motivo) ?? 0) + 1);

      if (res.ganador === colorA) victoriasA++;
      else if (res.ganador === undefined) tablas++;
      else victoriasB++;

      if (verbose) {
        console.log(
          `  pareja ${i + 1} · A con ${colorA} · ` +
            `${res.ganador ? `gana ${res.ganador}` : 'tablas'} (${res.motivo}, ${res.plies} plies)`,
        );
      }
    }
  }

  const segundos = (performance.now() - inicio) / 1000;
  const puntosA = victoriasA + tablas * 0.5;
  const porcentajeA = partidasJugadas > 0 ? (puntosA / partidasJugadas) * 100 : 0;
  console.log(
    `Resultado desde A: +${victoriasA} =${tablas} -${victoriasB} ` +
      `(${puntosA.toFixed(1)}/${partidasJugadas}, ${porcentajeA.toFixed(1)}%)`,
  );
  console.log(
    `Duración: ${segundos.toFixed(1)} s · plies medios: ` +
      `${(pliesTotales / Math.max(1, partidasJugadas)).toFixed(1)} · motivos: ` +
      `${[...motivos.entries()].map(([m, n]) => `${m}=${n}`).join(', ')}`,
  );
} finally {
  await server.close();
}
