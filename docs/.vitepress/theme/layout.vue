<script setup lang="ts">
import DefaultTheme from "vitepress/theme";
import mascot from "../../images/mascot.svg";
</script>

<template>
  <DefaultTheme.Layout>
    <template #home-hero-image>
      <!-- image-src: the default theme's responsive hero image sizing -->
      <img class="image-src" :src="mascot" alt="Chubby Hubby, the DataHub mascot" />
    </template>
  </DefaultTheme.Layout>
</template>
