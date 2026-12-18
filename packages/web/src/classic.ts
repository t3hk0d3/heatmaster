import "./style.css";
import { mount } from "./app.ts";
import { pageAppDeps } from "./page-deps.ts";

const root = document.getElementById("app");
if (root !== null) mount(root, pageAppDeps());
