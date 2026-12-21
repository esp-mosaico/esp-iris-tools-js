import { render } from "preact";
import "./i18n";
import "./state/theme";
import "./styles/app.css";
import { App } from "./App";

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}
