import type { AtRule, Container, Plugin, Rule } from "postcss";

/**
 * A PostCSS plugin that confines the desktop app's stylesheets to the
 * plugin's own elements: every top-level selector gets `scope` in front, and
 * rules for the document itself (:root, html, body, #root: the desktop app's
 * tokens and page setup) are dropped. Only files whose path passes `applies`
 * are changed.
 */
export function scopeCss(scope: string, applies: (file: string) => boolean): Plugin {
  return {
    postcssPlugin: "tourmaline-scope-css",
    Once(root) {
      const file = root.source?.input.file ?? "";
      if (!applies(file.replace(/\\/g, "/"))) return;
      root.walkRules((rule) => {
        if (insideRuleOrKeyframes(rule)) return;
        const selectors = rule.selectors.filter((s) => !/(^|[\s>+~,(])(:root|html|body|#root)(?![\w-])/.test(s));
        if (selectors.length === 0) {
          const parent = rule.parent;
          rule.remove();
          removeIfEmpty(parent);
          return;
        }
        rule.selectors = selectors.map((s) => `${scope} ${s}`);
      });
    },
  };
}

function insideRuleOrKeyframes(rule: Rule): boolean {
  for (let p = rule.parent; p && p.type !== "root"; p = p.parent) {
    if (p.type === "rule") return true;
    if (p.type === "atrule" && /keyframes$/i.test((p as AtRule).name)) return true;
  }
  return false;
}

/** An @media left with nothing in it once its rules are dropped. */
function removeIfEmpty(node: Container | undefined) {
  if (node && node.type === "atrule" && (node.nodes?.length ?? 0) === 0) {
    const parent = node.parent as Container | undefined;
    node.remove();
    removeIfEmpty(parent);
  }
}
