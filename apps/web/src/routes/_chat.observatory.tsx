import { createFileRoute } from "@tanstack/react-router";

import { ObservatoryDashboard } from "../components/observatory/ObservatoryDashboard";

export const Route = createFileRoute("/_chat/observatory")({
  component: ObservatoryDashboard,
});
