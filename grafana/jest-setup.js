// Jest setup provided by Grafana scaffolding
import './.config/jest-setup';
import { stubVariables } from './src/datasource/variables.stub';

// JSDOM lacks canvas.measureText, which @grafana/ui Combobox requires when rendering options.
HTMLCanvasElement.prototype.getContext = () => ({
  measureText: (text) => ({ width: text.length * 8 }),
});

// JSDOM lacks IntersectionObserver, which @grafana/ui's scroll container uses inside the Combobox dropdown.
global.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
};

// The editor lists and resolves dashboard variables; a test runs outside a dashboard unless it stubs some.
beforeEach(() => stubVariables({}));
