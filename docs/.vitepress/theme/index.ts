import mediumZoom from "medium-zoom";
import type { Theme } from "vitepress";
import { useRoute } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { theme, useOpenapi } from "vitepress-openapi/client";
import "vitepress-openapi/dist/style.css";
import { nextTick, onMounted, watch } from "vue";
import "./style.css";
import spec from "virtual:api-spec";
import Layout from "./layout.vue";

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    useOpenapi({
      spec,
      config: { operation: { hiddenSlots: ["playground", "code-samples", "branding"], cols: 1 } },
    });
    theme.enhanceApp({ app });
  },
  setup() {
    const route = useRoute();
    // Browser only: medium-zoom needs window, which SSR lacks.
    onMounted(() => {
      const zoom = mediumZoom({ background: "rgba(0, 0, 0, 0.7)", margin: 48 });
      // Page content is replaced on navigation; reattach to the new images.
      const attach = () => zoom.detach().attach('.vp-doc img:not([src*="/mascot-"])');
      attach();
      watch(
        () => route.path,
        () => nextTick(attach),
      );
    });
  },
} satisfies Theme;
