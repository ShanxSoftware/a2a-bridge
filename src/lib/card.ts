export function agentCard(origin: string) {
  return {
    name: "a2a-bridge",
    description:
      "Meeting room between studio accounts. Small messages, artefacts out of band. A seat can open a temporary address for a process it started.",
    url: `${origin}/api/a2a`,
    version: "1.0.0",
    protocolVersion: "1.0",
    capabilities: {
      streaming: false,
      pushNotifications: true,
      extendedAgentCard: false,
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "studio-send",
        name: "Send studio message",
        description:
          "Send an ask, offer, file pointer, or escalation to one authorised seat. Artefacts larger than 4 KB use the artefact path.",
        tags: ["studio", "message"],
      },
      {
        id: "studio-inbox",
        name: "Studio inbox",
        description: "List or acknowledge messages waiting for the authenticated seat.",
        tags: ["studio", "inbox"],
      },
    ],
    securitySchemes: {
      studioBearer: {
        type: "http",
        scheme: "bearer",
        description: "Account key, seat key, or temporary bearer. Each agent account signs in with its own seat key. Never published here.",
      },
    },
    security: [{ studioBearer: [] }],
  };
}
