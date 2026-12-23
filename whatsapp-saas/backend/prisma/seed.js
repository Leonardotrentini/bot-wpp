require("dotenv").config()

const crypto = require("crypto")
const { PrismaClient } = require("@prisma/client")
const bcrypt = require("bcryptjs")

const prisma = new PrismaClient()

async function main() {
  const planDefs = [
    {
      name: "ILIMITADO",
      slug: "free",
      description: "Acesso completo — até 50 grupos monitorados",
      priceMonthly: null,
      maxGroups: 50,
      active: true,
      sortOrder: 0,
    },
    {
      name: "Pro",
      slug: "pro",
      description: "Operação em escala",
      priceMonthly: 9900,
      maxGroups: 50,
      active: true,
      sortOrder: 1,
    },
  ]

  for (const p of planDefs) {
    await prisma.plan.upsert({
      where: { slug: p.slug },
      update: {
        name: p.name,
        description: p.description,
        priceMonthly: p.priceMonthly,
        maxGroups: p.maxGroups,
        active: p.active,
        sortOrder: p.sortOrder,
      },
      create: p,
    })
  }

  // Sem ADMIN_SEED_PASSWORD, um admin novo nasce com senha aleatória: nunca uma senha escrita no código.
  const email = process.env.ADMIN_SEED_EMAIL || "admin@vesto.local"
  const password = process.env.ADMIN_SEED_PASSWORD || crypto.randomBytes(24).toString("base64url")
  const hash = await bcrypt.hash(password, 10)

  const admin = await prisma.user.upsert({
    where: { email },
    update: {
      role: "ADMIN",
      name: "Administrador",
    },
    create: {
      email,
      name: "Administrador",
      passwordHash: hash,
      role: "ADMIN",
    },
  })

  const free = await prisma.plan.findUnique({ where: { slug: "free" } })
  if (free) {
    const existingSub = await prisma.subscription.findFirst({
      where: { userId: admin.id, status: "ACTIVE" },
    })
    if (!existingSub) {
      await prisma.subscription.create({
        data: { userId: admin.id, planId: free.id, status: "ACTIVE" },
      })
    }
  }

  const { ensureDefaultTags } = require("../src/lib/crmDefaults")
  await ensureDefaultTags(admin.id)

  console.log("[seed] Planos criados/atualizados: free, pro")
  if (process.env.NODE_ENV === "production" && !process.env.ADMIN_SEED_PASSWORD) {
    console.warn("[seed] AVISO: ADMIN_SEED_PASSWORD não definido — admin existente mantém senha anterior.")
  } else {
    console.log("[seed] Admin:", email)
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
