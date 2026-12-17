# Ajedrez progresivo escocés

Proyecto independiente para jugar y estudiar el
[ajedrez progresivo](https://es.wikipedia.org/wiki/Ajedrez_progresivo) en su variante escocesa.
Incluye el motor de reglas, sus pruebas y un tablero web local. No depende de ninguna plataforma
de ajedrez: solo de dos librerías genéricas de npm, [chessops](https://github.com/lichess-org/chessops)
(movimientos legales del ajedrez normal) y [chessground](https://github.com/lichess-org/chessground)
(renderizado del tablero).

## Probarlo

Requiere Node 22 o superior.

```bash
npm install
npm run dev
```

Abre <http://localhost:5173>. Se juega en el mismo equipo, moviendo por turnos los dos colores.

- **Deshacer** retrocede una jugada (no la serie completa).
- **Girar el tablero al cambiar de serie** deja siempre abajo al que mueve.
- **Posición (FEN progresivo)** permite copiar la posición o cargar una para probar casos puntuales.

## Reglas implementadas

- La serie N tiene N jugadas: blancas 1, negras 2, blancas 3, …
- Dar jaque termina la serie en el acto. El rival igual juega su serie completa.
- El jaque se esquiva en la primera jugada de la serie; si no se puede, es mate.
- Al paso: solo en la primera jugada de la serie, contra un peón que avanzó dos casillas en la
  serie anterior y no se movió más. Puede haber varios peones capturables a la vez.
- Sin jugadas legales y sin jaque, en cualquier momento de la serie: tablas por ahogado.
- Diez series seguidas sin capturas ni movimientos de peón: tablas (automáticas; no se evalúa
  la excepción de "salvo que se pueda forzar mate").
- Solo los dos reyes: tablas.

## FEN progresivo

```
<tablero> <turno> <enroques> <al paso> <sin progreso> <serie> +<hechas>
rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 1 2 +0
```

- **al paso**: casillas saltadas por los peones que avanzaron dos en la serie más reciente,
  concatenadas (`f6c6`), o `-`.
- **sin progreso**: series seguidas sin captura ni peón, contando la serie en curso si todavía
  no tiene ninguna.
- **serie**: número de la serie en curso, que es también su largo.
- **+hechas**: jugadas ya hechas en la serie.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo |
| `npm test` | Pruebas de reglas (Vitest) |
| `npm run typecheck` | Revisión de tipos |
| `npm run build` | Compila a `dist/` |
| `npm run entrenar-imitacion` | Genera un JSON de pesos por imitación de la IA |
| `npm run enfrentar-pesos` | Enfrenta dos modelos de pesos en partidas progresivas |

## Pesos de evaluación y aprendizaje por imitación

La evaluación posicional es lineal en 18 características (material, avance de peones,
desarrollo, seguridad del rey, etc.). Los pesos viven en `src/pesos.ts`:

- `PESOS_POR_DEFECTO` reproduce exactamente el comportamiento histórico de la IA.
- `OpcionesIA.pesos` acepta pesos parciales o completos y se propaga a la búsqueda y al
  worker web. Sin `pesos`, la IA usa los valores por defecto.
- `pesosAJSON` / `pesosDesdeJSON` permiten guardar y cargar pesos.
- En la interfaz web, el panel **Pesos de evaluación (IA)** permite cargar un JSON de pesos
  o volver a los defaults.

```ts
import { elegirMejorJugada } from './src/ia';

const { jugada } = elegirMejorJugada(estado, 2, true, {
  limiteMs: 5_000,
  pesos: { bonoJaque: 25, valorPieza: { pawn: 120 } },
});
```

`src/imitacion.ts` implementa el flujo de imitación:

1. `generarEjemplosImitacion(estados)` o `generarEjemplosAutojuego({ partidas, semilla })`
   consultan a la IA experta y guardan la posición resultante de su jugada frente a
   alternativas legales.
2. `entrenarPesosImitacion(ejemplos)` ajusta los pesos con ranking pairwise (regresión
   logística + SGD) e informa precisión y pérdida inicial/final.
3. Los pesos obtenidos se pueden usar directamente en `OpcionesIA.pesos`, guardar con
   `pesosAJSON` o cargar en la interfaz.

Ejemplo de entrenamiento por script:

```bash
npm run entrenar-imitacion -- --partidas 1 --max-series 4 --max-ejemplos 30 \
  --profundidad 1 --epocas 20 --salida pesos-imitacion.json
```

Para entrenar durante un tiempo acotado, el script genera ejemplos por bloques,
reserva un conjunto de validación, guarda checkpoints periódicos y conserva los
pesos con mejor validación:

```bash
npm run entrenar-imitacion -- --minutos 60 --max-series 4 --max-ejemplos 25000 \
  --bloque-ejemplos 4 --validacion-ejemplos 50 --profundidad 2 --limite-ms 200 \
  --semilla 2026 --checkpoint-segundos 60 --log-segundos 60 \
  --salida pesos-imitacion.json
```

### Enfrentar modelos

`npm run enfrentar-pesos` juega partidas entre dos perfiles de evaluación. Cada pareja
parte de la misma apertura aleatoria y cruza los colores para reducir el sesgo de salida:

```bash
npm run enfrentar-pesos -- --a defecto --b pesos-imitacion.json --parejas 20 \
  --profundidad 1 --limite-ms 60000 --limite-nodos 200 --max-series 30 \
  --prefijo 3 --semilla 1
```

- `--a` / `--b`: `defecto` o ruta a un JSON de pesos.
- `--parejas`: número de aperturas (se juegan dos partidas por pareja).
- `--limite-nodos`: límite determinista de nodos por jugada; con el mismo valor las
  partidas son reproducibles independientemente del reloj. Si se omite, se usa el
  límite de tiempo `--limite-ms`.
- `--max-series`: tope de series antes de adjudicar por material convencional.
- `--buscar-mates` / `--prevenir-mate`: activan esas fases de la búsqueda (desactivadas
  por defecto para aislar la evaluación).
- `--verbose`: muestra el resultado de cada partida.

Los pesos de `pesos-imitacion.json` incluyen un ajuste pequeño de los términos
posicionales (avance de peón, pareja de alfiles, desarrollo, centro, seguridad del rey
y jaque) y mantienen los valores de material aprendidos durante la imitación.

## Archivos

- `src/progresivo.ts`: **el motor**. Todo el estado y las reglas de la variante, sin DOM ni
  interfaz. Es la pieza reutilizable desde cualquier cliente (web, servidor, CLI).
- `src/progresivo.test.ts`: **la especificación ejecutable**. Cubre series, corte por jaque,
  mate, al paso, ahogado, tablas por diez series y el FEN extendido.
- `src/main.ts`: **la interfaz**. Conecta el motor con chessground: dibuja la posición, pide la
  promoción, gestiona deshacer/girar, carga y copia FEN, y permite cargar pesos.
- `src/pesos.ts`: pesos de evaluación, vector de 18 características, serialización JSON y
  conversión pesos/vector.
- `src/imitacion.ts`: generación de datos con la IA experta y entrenamiento de pesos por
  imitación (ranking pairwise).
- `src/ia.ts`: búsqueda (A* de mates, alfa-beta, prevención de mate) y evaluación.
- `src/estilo.css`: estilos del panel, la lista de series y el selector de promoción.
- `index.html`: esqueleto de la página (tablero + panel).
- `scripts/entrenar-imitacion.mjs`: script de entrenamiento por imitación.
- `scripts/enfrentar-pesos.mjs`: enfrentamiento reproducible entre perfiles de pesos.
- `pesos-imitacion.json`: pesos obtenidos en una sesión de entrenamiento por imitación
  de una hora, con ajuste posterior de los términos posicionales; se pueden cargar
  desde el panel de pesos de la interfaz.
- `package.json`, `tsconfig.json`, `.gitignore`: configuración del proyecto.

## El motor en dos minutos

`src/progresivo.ts` es puro: recibe un `Estado` y devuelve un `Estado` nuevo, sin mutar el
anterior. Eso hace trivial deshacer (guardar estados) y reutilizarlo desde otros entornos.

```ts
import { jugar, nuevaPartida, destinosParaTablero, aFen } from './src/progresivo';

let e = nuevaPartida();          // blancas, serie 1
e = jugar(e, { from: 12, to: 28 });  // e2-e4 (chessops usa casillas 0..63)
console.log(aFen(e));
console.log(destinosParaTablero(e));
```

Puntos de entrada principales:

| Export | Para qué |
|---|---|
| `nuevaPartida()` | Estado inicial |
| `jugar(estado, move)` | Aplica una jugada y valida la serie |
| `destinos(estado)` / `destinosParaTablero(estado)` | Jugadas legales, incluidas las al paso de la variante |
| `esLegal`, `esPromocion`, `hayJugadas` | Consultas puntuales |
| `aFen` / `desdeFen` | Serialización con el estado de la serie |
| `notacion` | PGN de la partida (`1.e4 2.e5 Nf6 3.Bc4 Qh5 Qxf7#`) |

### El detalle importante

chessops cambia el turno después de cada jugada. El progresivo no: dentro de una serie el mismo
color mueve varias veces. Por eso `jugar` guarda explícitamente `serie`, `hechas`, `dobles` y
`sinProgreso`, y devuelve el turno al jugador mientras le queden jugadas. Nada se deduce de la
paridad de la jugada.
