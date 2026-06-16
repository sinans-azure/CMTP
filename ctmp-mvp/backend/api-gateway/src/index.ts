import crypto from "node:crypto";
import express, { Request, Response } from "express";
import cors from "cors";

type Role = "admin" | "trainer" | "student";
type InstanceStatus = "requested" | "running" | "stopped" | "terminated";

interface Actor {
  id: string;
  email: string;
  role: Role;
}

interface User extends Actor {
  displayName: string;
  createdAt: string;
}

interface TrainingGroup {
  id: string;
  name: string;
  trainerId: string;
  studentIds: string[];
  createdAt: string;
}

interface AwsAccount {
  id: string;
  accountName: string;
  accountId: string;
  region: string;
  ownerId: string;
  createdAt: string;
}

interface InstanceRequest {
  id: string;
  name: string;
  ownerId: string;
  groupId?: string;
  awsAccountId?: string;
  instanceType: string;
  os: string;
  storageGb: number;
  status: InstanceStatus;
  createdAt: string;
  updatedAt: string;
}

interface AuditEvent {
  id: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  createdAt: string;
}

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const users = new Map<string, User>();
const groups = new Map<string, TrainingGroup>();
const awsAccounts = new Map<string, AwsAccount>();
const instances = new Map<string, InstanceRequest>();
const auditEvents: AuditEvent[] = [];

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

function currentActor(req: Request): Actor {
  const role = (req.header("x-user-role") ?? "student").toLowerCase();
  const normalizedRole: Role =
    role === "admin" || role === "trainer" || role === "student" ? role : "student";

  return {
    id: req.header("x-user-id") ?? `${normalizedRole}-demo-user`,
    email: req.header("x-user-email") ?? `${normalizedRole}@ctmp.local`,
    role: normalizedRole
  };
}

function requireRole(req: Request, res: Response, roles: Role[]): Actor | undefined {
  const actor = currentActor(req);

  if (!roles.includes(actor.role)) {
    res.status(403).json({ error: "Forbidden", requiredRoles: roles });
    return undefined;
  }

  return actor;
}

function audit(actor: Actor, action: string, targetType: string, targetId: string) {
  auditEvents.unshift({
    id: id(),
    actorId: actor.id,
    action,
    targetType,
    targetId,
    createdAt: now()
  });
}

function requireBodyString(req: Request, res: Response, field: string): string | undefined {
  const value = req.body?.[field];

  if (typeof value !== "string" || value.trim().length === 0) {
    res.status(400).json({ error: `Missing required field: ${field}` });
    return undefined;
  }

  return value.trim();
}

app.get("/health", (_, res) => {
  res.json({
    status: "healthy",
    service: "api-gateway",
    version: "1.0.0"
  });
});

app.get("/me", (req, res) => {
  res.json(currentActor(req));
});

app.get("/users", (req, res) => {
  if (!requireRole(req, res, ["admin", "trainer"])) return;
  res.json({ data: Array.from(users.values()) });
});

app.post("/users", (req, res) => {
  const actor = requireRole(req, res, ["admin"]);
  if (!actor) return;

  const email = requireBodyString(req, res, "email");
  const displayName = requireBodyString(req, res, "displayName");
  const role = req.body?.role as Role;

  if (!email || !displayName) return;
  if (!["admin", "trainer", "student"].includes(role)) {
    res.status(400).json({ error: "role must be admin, trainer, or student" });
    return;
  }

  const user: User = { id: id(), email, displayName, role, createdAt: now() };
  users.set(user.id, user);
  audit(actor, "user.created", "user", user.id);

  res.status(201).json({ data: user });
});

app.get("/training-groups", (req, res) => {
  const actor = currentActor(req);
  const data = Array.from(groups.values()).filter((group) => {
    if (actor.role === "admin") return true;
    if (actor.role === "trainer") return group.trainerId === actor.id;
    return group.studentIds.includes(actor.id);
  });

  res.json({ data });
});

app.post("/training-groups", (req, res) => {
  const actor = requireRole(req, res, ["admin", "trainer"]);
  if (!actor) return;

  const name = requireBodyString(req, res, "name");
  if (!name) return;

  const group: TrainingGroup = {
    id: id(),
    name,
    trainerId: req.body?.trainerId ?? actor.id,
    studentIds: Array.isArray(req.body?.studentIds) ? req.body.studentIds : [],
    createdAt: now()
  };

  groups.set(group.id, group);
  audit(actor, "training-group.created", "training-group", group.id);

  res.status(201).json({ data: group });
});

app.get("/aws-accounts", (req, res) => {
  const actor = requireRole(req, res, ["admin", "trainer"]);
  if (!actor) return;

  const data = Array.from(awsAccounts.values()).filter((account) => {
    return actor.role === "admin" || account.ownerId === actor.id;
  });

  res.json({ data });
});

app.post("/aws-accounts", (req, res) => {
  const actor = requireRole(req, res, ["admin", "trainer"]);
  if (!actor) return;

  const accountName = requireBodyString(req, res, "accountName");
  const accountId = requireBodyString(req, res, "accountId");
  if (!accountName || !accountId) return;

  const account: AwsAccount = {
    id: id(),
    accountName,
    accountId,
    region: req.body?.region ?? "us-east-1",
    ownerId: actor.id,
    createdAt: now()
  };

  awsAccounts.set(account.id, account);
  audit(actor, "aws-account.registered", "aws-account", account.id);

  res.status(201).json({ data: account });
});

app.get("/instances", (req, res) => {
  const actor = currentActor(req);
  const data = Array.from(instances.values()).filter((instance) => {
    return actor.role === "admin" || actor.role === "trainer" || instance.ownerId === actor.id;
  });

  res.json({ data });
});

app.post("/instances", (req, res) => {
  const actor = requireRole(req, res, ["student", "trainer", "admin"]);
  if (!actor) return;

  const name = requireBodyString(req, res, "name");
  if (!name) return;

  const created = now();
  const instance: InstanceRequest = {
    id: id(),
    name,
    ownerId: req.body?.ownerId ?? actor.id,
    groupId: req.body?.groupId,
    awsAccountId: req.body?.awsAccountId,
    instanceType: req.body?.instanceType ?? "t3.medium",
    os: req.body?.os ?? "Ubuntu 22.04",
    storageGb: Number(req.body?.storageGb ?? 50),
    status: "requested",
    createdAt: created,
    updatedAt: created
  };

  instances.set(instance.id, instance);
  audit(actor, "instance.requested", "instance", instance.id);

  res.status(202).json({
    data: instance,
    queue: "instance-requests"
  });
});

app.post("/instances/:id/actions/:action", (req, res) => {
  const actor = requireRole(req, res, ["student", "trainer", "admin"]);
  if (!actor) return;

  const instance = instances.get(req.params.id);
  const action = req.params.action;

  if (!instance) {
    res.status(404).json({ error: "Instance not found" });
    return;
  }

  const statusByAction: Record<string, InstanceStatus> = {
    start: "running",
    stop: "stopped",
    terminate: "terminated",
    reboot: "running"
  };

  const status = statusByAction[action];
  if (!status) {
    res.status(400).json({ error: "action must be start, stop, reboot, or terminate" });
    return;
  }

  instance.status = status;
  instance.updatedAt = now();
  audit(actor, `instance.${action}`, "instance", instance.id);

  res.json({ data: instance, queue: "instance-requests" });
});

app.post("/ai/recommend", (req, res) => {
  const prompt = String(req.body?.prompt ?? req.body?.description ?? "").toLowerCase();

  const recommendation = {
    instanceType: prompt.includes("kubernetes") || prompt.includes("jenkins") ? "t3.large" : "t3.medium",
    os: prompt.includes("windows") ? "Windows Server 2022" : "Ubuntu 22.04",
    storageGb: prompt.includes("docker") || prompt.includes("kubernetes") ? 80 : 50,
    notes: [
      "Use a training security group with only required inbound ports.",
      "Tag the instance with group, owner, and expiry metadata.",
      "Stop or terminate the instance after the lab window closes."
    ]
  };

  res.json({ data: recommendation });
});

app.post("/ai/lab-guide", (req, res) => {
  const topic = String(req.body?.topic ?? "Cloud training lab").trim();

  res.json({
    data: {
      title: `${topic} Lab`,
      objectives: ["Provision a training VM", "Connect securely", "Complete validation tasks"],
      estimatedMinutes: 90,
      instanceDefaults: {
        instanceType: "t3.medium",
        os: "Ubuntu 22.04",
        storageGb: 50
      }
    }
  });
});

app.get("/audit-logs", (req, res) => {
  if (!requireRole(req, res, ["admin", "trainer"])) return;
  res.json({ data: auditEvents.slice(0, 100) });
});

const PORT = Number(process.env.PORT ?? 3000);

app.listen(PORT, () => {
  console.log(`API Gateway running on ${PORT}`);
});
