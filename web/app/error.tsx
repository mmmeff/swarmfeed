"use client";

import { Button } from "@/components/ui/button.tsx";

export default function ErrorPage() {
  return (
    <main className="empty">
      <p>Swarmfeed lost its connection to the host.</p>
      <Button onClick={() => window.location.reload()}>Reconnect</Button>
    </main>
  );
}
