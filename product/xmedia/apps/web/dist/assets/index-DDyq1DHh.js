import { g as getDefaultExportFromCjs } from "./mp4box-B8Dr3sm0.js";
import { r as requireReactDom } from "./index-C1LC0lVS.js";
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
var reactDomExports = requireReactDom();
const index = /* @__PURE__ */ getDefaultExportFromCjs(reactDomExports);
const index$1 = /* @__PURE__ */ _mergeNamespaces({
  __proto__: null,
  default: index
}, [reactDomExports]);
export {
  index$1 as i
};
//# sourceMappingURL=index-DDyq1DHh.js.map
