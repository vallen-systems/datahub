---
aside: false
outline: false
---

<script setup lang="ts">
import { useRoute } from 'vitepress'

const route = useRoute()
</script>

<OAOperation :operationId="route.data.params.operationId" />

<!-- @content -->
