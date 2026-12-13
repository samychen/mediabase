import { g as getDefaultExportFromCjs, r as requireMp4box_all } from "./mp4box-B8Dr3sm0.js";
function _mergeNamespaces(n, m) {
  for (var i = 0; i < m.length; i++) {
    const e = m[i];
    if (typeof e !== "string" && !Array.isArray(e)) {
      for (const k in e) {
        if (k !== "default" && !(k in n)) {
          const d = Object.getOwnPropertyDescriptor(e, k);
          if (d) {
            Object.defineProperty(n, k, d.get ? d : {
              enumerable: true,
              get: () => e[k]
            });
          }
        }
      }
    }
  }
  return Object.freeze(Object.defineProperty(n, Symbol.toStringTag, { value: "Module" }));
}
var mp4box_allExports = requireMp4box_all();
const mp4box_all = /* @__PURE__ */ getDefaultExportFromCjs(mp4box_allExports);
const mp4box_all$1 = /* @__PURE__ */ _mergeNamespaces({
  __proto__: null,
  default: mp4box_all
}, [mp4box_allExports]);
export {
  mp4box_all$1 as m
};
