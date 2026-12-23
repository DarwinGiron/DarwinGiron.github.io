// =========================================================
// reportes-comun.js
// Lo que comparten las pantallas de hub/reportes: nuevo, historial y validar.
// Usan los scripts globales de /js (config, firebase-init, auth, reportes).
// =========================================================

import { iniciales } from "./utils.js";

/** Encabezado y menú: quién entró y qué secciones puede ver. */
export function prepararPagina(perfil, permisos) {
  const nombre = perfil.nombre || perfil.correo;
  document.getElementById("texto-usuario").textContent = nombre;
  document.getElementById("avatar-usuario").textContent = iniciales(nombre);
  document.getElementById("btn-salir").addEventListener("click", () => cerrarSesionYSalir());
  aplicarVisibilidadNav(perfil, permisos);
}

/** Quien valida ve los reportes de todos; los demás, solo los suyos (así lo exigen las reglas). */
export const puedeValidar = (perfil, permisos) => perfil.rol === "admin" || permisos?.validacion === true;

/** Pide a Cloudinary la foto ya reducida: la original pesa mucho para una miniatura. */
export const fotoReducida = (url, ancho, recorte = "") =>
  String(url || "").replace(/(res\.cloudinary\.com\/[^/]+\/image\/upload\/)/, `$1w_${ancho}${recorte},q_auto,f_auto/`);

// Si Cloudinary no entrega la versión reducida, se usa la original (data-original).
document.addEventListener("error", ({ target }) => {
  if (target.dataset?.original && target.src !== target.dataset.original) target.src = target.dataset.original;
}, true);

/**
 * Cuenta reportes en el servidor (1 lectura por conteo). El SDK "compat" no
 * trae count(), así que se llama al servicio con la sesión del usuario.
 * @param {Array<[string, "EQUAL"|"GREATER_THAN_OR_EQUAL"|"LESS_THAN_OR_EQUAL", string|boolean|Date]>} condiciones
 */
export async function contarReportes(condiciones) {
  const valor = (v) => (v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === "boolean" ? { booleanValue: v } : { stringValue: v });
  const filtros = condiciones.map(([campo, op, v]) => ({ fieldFilter: { field: { fieldPath: campo }, op, value: valor(v) } }));
  const porFecha = condiciones.some(([campo]) => campo === "fechaHora");
  const respuesta = await fetch(
    `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents:runAggregationQuery`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await auth.currentUser.getIdToken()}` },
      body: JSON.stringify({ structuredAggregationQuery: {
        structuredQuery: {
          from: [{ collectionId: "reportes" }],
          where: { compositeFilter: { op: "AND", filters: filtros } },
          // El mismo orden que la lista, para que use el mismo índice.
          ...(porFecha ? { orderBy: [{ field: { fieldPath: "fechaHora" }, direction: "DESCENDING" }] } : {}),
        },
        aggregations: [{ alias: "n", count: {} }],
      } }),
    }
  );
  if (!respuesta.ok) throw new Error(`Conteo: ${respuesta.status}`);
  window.MedidorLecturas?.contar("reportes (conteo)", 1);
  return Number((await respuesta.json())[0].result.aggregateFields.n.integerValue);
}

/** Reportes propios que el coordinador corrigió o comentó y que su autor aún no ha visto. */
export async function avisosSinVer(uid) {
  try {
    const snap = await colReportes.where("inspectorUid", "==", uid).where("cambioSinVer", "==", true).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (error) {
    console.warn("No se pudieron leer los avisos:", error);
    return [];
  }
}

/** Foto a pantalla completa. Usa el <dialog id="visor"> de la página. */
export function crearVisor(alCerrar = () => {}) {
  const visor = document.getElementById("visor");
  let fotos = [], actual = 0;
  const ver = (i) => {
    actual = (i + fotos.length) % fotos.length;
    visor.querySelector("img").src = fotos[actual];
    visor.classList.toggle("visor--una", fotos.length < 2);
  };
  visor.addEventListener("click", (evento) => {
    const accion = evento.target.dataset.visor;
    if (accion === "cerrar" || evento.target === visor) visor.close();
    else if (accion) ver(actual + Number(accion));
  });
  visor.addEventListener("keydown", (evento) => {
    if (evento.key === "ArrowLeft") ver(actual - 1);
    if (evento.key === "ArrowRight") ver(actual + 1);
  });
  visor.addEventListener("close", () => alCerrar(actual));
  return (lista, i = 0) => { fotos = lista; ver(i); visor.showModal(); };
}
