import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { actorHasAccess, adminDatabase, authenticatedActor } from "@/app/lib/firebase-admin";
import { normalizePhoneNumber } from "@/app/lib/phone";

const paymentSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  amount: z.number().finite().positive(),
  date: z.string().datetime(),
  notes: z.string().max(500).optional(),
}).strict();

const productSchema = z.object({
  id: z.string().min(1).max(80),
  category: z.enum(["Electronics", "Accessories"]).optional(),
  brand: z.string().trim().max(80),
  model: z.string().trim().max(120),
  productName: z.string().trim().max(200).optional(),
  imei: z.string().trim().max(20),
  quantity: z.number().int().min(1).max(1000),
  rate: z.number().finite().min(0),
  discount: z.number().finite().min(0),
}).strict().refine((product) => product.discount <= product.quantity * product.rate, {
  message: "A product discount cannot exceed its line amount.",
}).refine((product) => {
  const cat = product.category ?? "Electronics";
  if (cat === "Electronics") return !!(product.brand && product.model);
  if (cat === "Accessories") return !!(product.productName);
  return true;
}, { message: "Electronics require brand and model; Accessories require a product name." });

const commonSchema = {
  customerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  customerName: z.string().trim().min(2).max(120),
  contactNumber: z.string().trim().min(7).max(20),
  customerAddress: z.string().trim().max(500).optional().default(""),
  createdAt: z.string().datetime(),
  payments: z.array(paymentSchema).max(100),
};

const saleSchema = z.object({
  ...commonSchema,
  invoiceNumber: z.string().trim().min(1).max(120).optional(),
  invoiceDate: z.string().datetime(),
  products: z.array(productSchema).min(1).max(80),
  subtotal: z.number().finite().min(0),
  discount: z.number().finite().min(0),
  tax: z.number().finite().min(0),
  finalAmount: z.number().finite().min(0),
}).strict();

const serviceSchema = z.object({
  ...commonSchema,
  serviceNumber: z.string().trim().min(1).max(120).optional(),
  vendorId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  inDate: z.string().datetime(),
  category: z.enum(["Electronics", "Accessories"]).optional(),
  brand: z.string().trim().max(80),
  mobileModel: z.string().trim().max(120),
  productName: z.string().trim().max(200).optional(),
  imei: z.string().trim().max(20),
  reportedFault: z.string().trim().min(3).max(2000),
  technicianNotes: z.string().max(4000),
  receivedConditions: z.array(z.string().max(80)).max(12),
  remarks: z.string().max(2000),
  status: z.literal("Received"),
  serviceAmount: z.number().finite().min(0),
  discount: z.number().finite().min(0),
  tax: z.number().finite().min(0).optional(),
  finalAmount: z.number().finite().min(0),
  readyAt: z.string().datetime().optional(),
  deliveryOutDate: z.string().datetime().optional(),
  deliveryOutPerson: z.string().max(120).optional(),
  deliveryRemarks: z.string().max(2000).optional(),
}).strict().refine((svc) => {
  const cat = svc.category ?? "Electronics";
  if (cat === "Electronics") return !!(svc.brand && svc.mobileModel);
  if (cat === "Accessories") return !!(svc.productName);
  return true;
}, { message: "Electronics require brand and model; Accessories require a product name." });

const createSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sales"), prefix: z.string().regex(/^[A-Z0-9]{2,6}$/), record: saleSchema }).strict(),
  z.object({ kind: z.literal("services"), prefix: z.string().regex(/^[A-Z0-9]{2,6}$/), record: serviceSchema }).strict(),
]);

const saleEditSchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  contactNumber: z.string().trim().min(7).max(20),
  customerAddress: z.string().trim().max(500).optional().default(""),
  invoiceDate: z.string().datetime(),
  products: z.array(productSchema).min(1).max(80),
  subtotal: z.number().finite().min(0),
  discount: z.number().finite().min(0),
  tax: z.number().finite().min(0),
  finalAmount: z.number().finite().min(0),
}).strict();

const serviceEditSchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  contactNumber: z.string().trim().min(7).max(20),
  customerAddress: z.string().trim().max(500).optional().default(""),
  inDate: z.string().datetime(),
  category: z.enum(["Electronics", "Accessories"]).optional(),
  brand: z.string().trim().max(80),
  mobileModel: z.string().trim().max(120),
  productName: z.string().trim().max(200).optional(),
  imei: z.string().trim().max(20),
  reportedFault: z.string().trim().min(1).max(2000),
  technicianNotes: z.string().max(4000).optional().default(""),
  receivedConditions: z.array(z.string().max(80)).max(12).optional().default([]),
  remarks: z.string().max(2000).optional().default(""),
  serviceAmount: z.number().finite().min(0),
  discount: z.number().finite().min(0),
  tax: z.number().finite().min(0).optional(),
  finalAmount: z.number().finite().min(0),
  vendorId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
}).strict().refine((svc) => {
  const cat = svc.category ?? "Electronics";
  if (cat === "Electronics") return !!(svc.brand && svc.mobileModel);
  if (cat === "Accessories") return !!(svc.productName);
  return true;
}, { message: "Electronics require brand and model; Accessories require a product name." });

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("payment"),
    kind: z.enum(["sales", "services"]),
    recordId: z.string().uuid(),
    payment: paymentSchema.omit({ id: true }).extend({ id: z.string().max(80).optional() }),
  }).strict(),
  z.object({
    action: z.literal("service-status"),
    recordId: z.string().uuid(),
    status: z.enum(["Received", "In progress", "Ready", "Returned"]),
    deliveryOutDate: z.string().datetime().optional(),
    deliveryOutPerson: z.string().trim().min(1).max(120).optional(),
    deliveryRemarks: z.string().max(2000).optional(),
    readyAt: z.string().datetime().optional(),
    returnOutcome: z.enum(["Repaired", "Not repaired"]).optional(),
    refundAmount: z.number().finite().min(0).optional(),
    serviceAmount: z.number().finite().min(0).optional(),
    tax: z.number().finite().min(0).optional(),
    reopen: z.literal(true).optional(),
  }).strict(),
  z.object({
    action: z.literal("service-vendor"),
    recordId: z.string().uuid(),
    vendorId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable(),
  }).strict(),
  z.object({
    action: z.literal("edit-sale"),
    recordId: z.string().uuid(),
    record: saleEditSchema,
  }).strict(),
  z.object({
    action: z.literal("edit-service"),
    recordId: z.string().uuid(),
    record: serviceEditSchema,
  }).strict(),
]);

const deleteSchema = z.object({
  kind: z.enum(["sales", "services"]),
  recordId: z.string().uuid(),
}).strict();

function responseError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

function rounded(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function sumPayments(payments: Array<{ amount: number }>): number {
  return rounded(payments.reduce((sum, payment) => sum + payment.amount, 0));
}

function paymentStatus(total: number, paid: number): "Paid" | "Partially paid" | "Unpaid" {
  if (paid >= total) return "Paid";
  return paid > 0 ? "Partially paid" : "Unpaid";
}

function paymentDocument(createdBy: string, kind: "sales" | "services", recordId: string, payment: {
  id: string; amount: number; date: string; notes?: string;
}) {
  return {
    paymentId: payment.id,
    relatedType: kind === "sales" ? "SALE" : "SERVICE",
    relatedDocumentId: recordId,
    amount: payment.amount,
    paymentDate: payment.date,
    notes: payment.notes ?? "",
    createdAt: FieldValue.serverTimestamp(),
    createdBy,
  };
}

export async function POST(request: Request) {
  let actor;
  try { actor = await authenticatedActor(request); }
  catch { return responseError("Server-side Firebase Admin credentials are not configured.", 503); }
  if (!actor) return responseError("Sign in is required.", 401);

  let raw: unknown;
  try { raw = await request.json(); }
  catch { return responseError("Request body must be valid JSON.", 400); }
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return responseError(parsed.error.issues[0]?.message ?? "The invoice data is invalid.", 400);
  if (!actorHasAccess(actor, parsed.data.kind, "edit")) return responseError("You do not have edit access to this module.", 403);

  try {
    const uid = actor.shopId;
    const db = adminDatabase();
    const { kind, prefix, record } = parsed.data;
    const year = Number(new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata", year: "numeric",
    }).format(new Date()));
    const total = kind === "sales"
      ? rounded(record.products.reduce((sum, product) => sum + product.quantity * product.rate - product.discount, 0) - record.discount + record.tax)
      : rounded(record.serviceAmount - record.discount + (record.tax ?? 0));
    if (kind === "sales" && record.discount > record.products.reduce((sum, product) => sum + product.quantity * product.rate - product.discount, 0)) {
      return responseError("Invoice discount cannot exceed the product subtotal.", 400);
    }
    if (kind === "services" && record.discount > record.serviceAmount) {
      return responseError("Service discount cannot exceed the service amount.", 400);
    }
    const initialPayments = record.payments.map((payment) => ({
      ...payment,
      date: new Date().toISOString(),
    }));
    const paid = sumPayments(initialPayments);
    if (paid > total) return responseError("Payments cannot exceed the final amount.", 400);

    const recordId = randomUUID();
    const customerId = record.customerId || randomUUID();
    const counterRef = db.doc(`shops/${uid}/counters/${kind}-${year}`);
    const recordRef = db.doc(`shops/${uid}/${kind}/${recordId}`);
    const customerRef = db.doc(`shops/${uid}/customers/${customerId}`);
    const requestedInvoiceNumber = kind === "sales" ? record.invoiceNumber?.trim() : undefined;
    const requestedServiceNumber = kind === "services" ? record.serviceNumber?.trim() : undefined;
    const requestedVendorId = kind === "services" ? record.vendorId : undefined;
    const requestedNumber = requestedInvoiceNumber || requestedServiceNumber;
    const invoiceNumber = await db.runTransaction(async (transaction) => {
      const [counterSnapshot, customerSnapshot, matchingCustomers] = await Promise.all([
        transaction.get(counterRef),
        transaction.get(customerRef),
        transaction.get(db.collection(`shops/${uid}/customers`).where("phone", "==", record.contactNumber).limit(1)),
      ]);
      const vendorSnapshot = requestedVendorId
        ? await transaction.get(db.doc(`shops/${uid}/vendors/${requestedVendorId}`))
        : undefined;
      if (requestedVendorId && !vendorSnapshot?.exists) throw new Error("VENDOR_NOT_FOUND");
      if (vendorSnapshot?.data()?.deleting === true) throw new Error("VENDOR_DELETING");
      const matchingServiceNumbers = requestedServiceNumber
        ? await transaction.get(db.collection(`shops/${uid}/services`).where("serviceNumber", "==", requestedServiceNumber).limit(1))
        : undefined;
      const matchingInvoiceNumbers = requestedInvoiceNumber
        ? await transaction.get(db.collection(`shops/${uid}/sales`).where("invoiceNumber", "==", requestedInvoiceNumber).limit(1))
        : undefined;
      if (matchingServiceNumbers?.size) throw new Error("SERVICE_NUMBER_EXISTS");
      if (matchingInvoiceNumbers?.size) throw new Error("INVOICE_NUMBER_EXISTS");
      const existingCustomer = customerSnapshot.exists ? customerSnapshot : matchingCustomers.docs[0];
      const resolvedCustomerRef = existingCustomer?.ref ?? customerRef;
      const resolvedCustomerId = resolvedCustomerRef.id;
      if (existingCustomer) {
        const existingPhone = normalizePhoneNumber(String(existingCustomer.data()?.phone ?? ""));
        const submittedPhone = normalizePhoneNumber(record.contactNumber);
        if (existingPhone && existingPhone !== submittedPhone) {
          throw new Error("CUSTOMER_CONTACT_MISMATCH");
        }
      } else {
        transaction.set(resolvedCustomerRef, {
          id: resolvedCustomerId,
          name: record.customerName,
          phone: record.contactNumber,
          email: "",
          address: record.customerAddress ?? "",
          createdAt: record.createdAt,
        });
      }

      const current = counterSnapshot.exists ? Number(counterSnapshot.data()?.value) : 0;
      if (!Number.isSafeInteger(current) || current < 0) throw new Error("COUNTER_INVALID");
      const next = current + 1;
      const generatedNumber = `${prefix}-${year}-${String(next).padStart(4, "0")}`;
      const number = requestedNumber || generatedNumber;
      const requestedSequence = requestedNumber
        ? Number(requestedNumber.match(new RegExp(`^${prefix}-${year}-(\\d+)$`))?.[1] ?? 0)
        : 0;
      const common = {
        ...record,
        id: recordId,
        customerId: resolvedCustomerId,
        createdBy: actor.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (kind === "sales") {
        const sale = record;
        const subtotal = rounded(sale.products.reduce((sum, product) => sum + product.quantity * product.rate - product.discount, 0));
        transaction.set(recordRef, {
          ...common,
          invoiceNumber: number,
          subtotal,
          finalAmount: total,
          paymentStatus: paymentStatus(total, paid),
          payments: initialPayments,
        });
      } else {
        transaction.set(recordRef, {
          ...common,
          serviceNumber: number,
          finalAmount: total,
          payments: initialPayments,
        });
      }
      transaction.set(counterRef, {
        value: requestedNumber ? Math.max(current, requestedSequence) : next,
        updatedAt: FieldValue.serverTimestamp(),
      });
      for (const payment of initialPayments) {
        transaction.create(db.doc(`shops/${uid}/payments/${payment.id}`), paymentDocument(actor.uid, kind, recordId, payment));
      }
      transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
        type: kind === "sales" ? "SALE_CREATED" : "SERVICE_CREATED",
        relatedType: kind === "sales" ? "SALE" : "SERVICE",
        relatedDocumentId: recordId,
          customerId: resolvedCustomerId,
        customerName: record.customerName,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: actor.uid,
      });
      return number;
    });
    return Response.json({ id: recordId, number: invoiceNumber }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === "CUSTOMER_CONTACT_MISMATCH") {
      return responseError("The selected customer has a different contact number.", 409);
    }
    if (error instanceof Error && error.message === "SERVICE_NUMBER_EXISTS") {
      return responseError("That service bill number is already in use.", 409);
    }
    if (error instanceof Error && error.message === "INVOICE_NUMBER_EXISTS") {
      return responseError("That invoice number is already in use.", 409);
    }
    if (error instanceof Error && error.message === "VENDOR_NOT_FOUND") {
      return responseError("The selected service vendor could not be found.", 400);
    }
    if (error instanceof Error && error.message === "VENDOR_DELETING") {
      return responseError("This service vendor is being deleted. Select another vendor.", 409);
    }
    if (error instanceof Error && error.message === "COUNTER_INVALID") {
      return responseError("The invoice sequence is invalid. Contact your administrator.", 500);
    }
    console.error("Trusted invoice creation failed.", error);
    return responseError("The invoice could not be saved. Check Firebase Admin setup and try again.", 500);
  }
}

export async function PATCH(request: Request) {
  let actor;
  try { actor = await authenticatedActor(request); }
  catch { return responseError("Server-side Firebase Admin credentials are not configured.", 503); }
  if (!actor) return responseError("Sign in is required.", 401);

  let raw: unknown;
  try { raw = await request.json(); }
  catch { return responseError("Request body must be valid JSON.", 400); }
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) return responseError(parsed.error.issues[0]?.message ?? "The update data is invalid.", 400);
  const canEditRecord = parsed.data.action === "payment"
    ? actorHasAccess(actor, parsed.data.kind, "edit")
    : parsed.data.action === "edit-sale"
      ? actorHasAccess(actor, "sales", "edit")
      : parsed.data.action === "service-status"
        ? actorHasAccess(actor, "services", "edit")
          || (parsed.data.status === "Returned" && actorHasAccess(actor, "ready", "edit"))
        : actorHasAccess(actor, "services", "edit");
  if (!canEditRecord) return responseError("You do not have edit access to this module.", 403);

  try {
    const uid = actor.shopId;
    const db = adminDatabase();
    const update = parsed.data;
    if (update.action === "edit-sale") {
      const recordRef = db.doc(`shops/${uid}/sales/${update.recordId}`);
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(recordRef);
        if (!snapshot.exists) throw new Error("RECORD_NOT_FOUND");
        const current = snapshot.data()!;
        const payments = Array.isArray(current.payments) ? current.payments as Array<{ amount: number }> : [];
        const paid = sumPayments(payments);
        const subtotal = rounded(update.record.products.reduce((sum, p) => sum + p.quantity * p.rate - p.discount, 0));
        const total = rounded(subtotal - update.record.discount + update.record.tax);

        transaction.update(recordRef, {
          customerName: update.record.customerName,
          contactNumber: update.record.contactNumber,
          customerAddress: update.record.customerAddress ?? "",
          invoiceDate: update.record.invoiceDate,
          products: update.record.products,
          subtotal,
          discount: update.record.discount,
          tax: update.record.tax,
          finalAmount: total,
          paymentStatus: paymentStatus(total, paid),
          updatedAt: FieldValue.serverTimestamp(),
        });

        transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
          type: "SALE_UPDATED",
          relatedType: "SALE",
          relatedDocumentId: update.recordId,
          customerName: update.record.customerName,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: actor.uid,
        });
      });
      return Response.json({ success: true });
    }

    if (update.action === "edit-service") {
      const recordRef = db.doc(`shops/${uid}/services/${update.recordId}`);
      const vendorRef = update.record.vendorId ? db.doc(`shops/${uid}/vendors/${update.record.vendorId}`) : undefined;
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(recordRef);
        if (!snapshot.exists) throw new Error("RECORD_NOT_FOUND");
        const vendorSnapshot = vendorRef ? await transaction.get(vendorRef) : undefined;
        if (vendorRef && !vendorSnapshot?.exists) throw new Error("VENDOR_NOT_FOUND");
        if (vendorSnapshot?.data()?.deleting === true) throw new Error("VENDOR_DELETING");

        const total = rounded(update.record.serviceAmount - update.record.discount + (update.record.tax ?? 0));

        transaction.update(recordRef, {
          customerName: update.record.customerName,
          contactNumber: update.record.contactNumber,
          customerAddress: update.record.customerAddress ?? "",
          inDate: update.record.inDate,
          category: update.record.category ?? "Electronics",
          brand: update.record.brand,
          mobileModel: update.record.mobileModel,
          productName: update.record.productName ?? "",
          imei: update.record.imei,
          reportedFault: update.record.reportedFault,
          technicianNotes: update.record.technicianNotes ?? "",
          receivedConditions: update.record.receivedConditions ?? [],
          remarks: update.record.remarks ?? "",
          serviceAmount: update.record.serviceAmount,
          discount: update.record.discount,
          tax: update.record.tax ?? 0,
          finalAmount: total,
          vendorId: update.record.vendorId || FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        });

        transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
          type: "SERVICE_UPDATED",
          relatedType: "SERVICE",
          relatedDocumentId: update.recordId,
          customerName: update.record.customerName,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: actor.uid,
        });
      });
      return Response.json({ success: true });
    }

    if (update.action === "payment") {
      const payment = { ...update.payment, id: update.payment.id || randomUUID(), date: new Date().toISOString() };
      const recordRef = db.doc(`shops/${uid}/${update.kind}/${update.recordId}`);
      const paymentRef = db.doc(`shops/${uid}/payments/${payment.id}`);
      await db.runTransaction(async (transaction) => {
        const recordSnapshot = await transaction.get(recordRef);
        if (!recordSnapshot.exists) throw new Error("RECORD_NOT_FOUND");
        const record = recordSnapshot.data()!;
        const currentPayments = Array.isArray(record.payments) ? record.payments as Array<{ id: string; amount: number }> : [];
        if (currentPayments.some((item) => item.id === payment.id)) throw new Error("PAYMENT_EXISTS");
        const total = update.kind === "sales"
          ? Number(record.finalAmount)
          : Number(record.serviceAmount) - Number(record.discount);
        const paid = sumPayments(currentPayments);
        if (!Number.isFinite(total) || !Number.isFinite(paid) || payment.amount > total - paid) {
          throw new Error("PAYMENT_EXCEEDS_BALANCE");
        }
        transaction.update(recordRef, {
          payments: [...currentPayments, payment],
          ...(update.kind === "sales" ? { paymentStatus: paymentStatus(total, paid + payment.amount) } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.create(paymentRef, paymentDocument(actor.uid, update.kind, update.recordId, payment));
        transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
          type: "PAYMENT_RECORDED",
          relatedType: update.kind === "sales" ? "SALE" : "SERVICE",
          relatedDocumentId: update.recordId,
          amount: payment.amount,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: actor.uid,
        });
      });
      return Response.json({ success: true });
    }

    if (update.action === "service-vendor") {
      const recordRef = db.doc(`shops/${uid}/services/${update.recordId}`);
      const vendorRef = update.vendorId ? db.doc(`shops/${uid}/vendors/${update.vendorId}`) : undefined;
      await db.runTransaction(async (transaction) => {
        const recordSnapshot = await transaction.get(recordRef);
        const vendorSnapshot = vendorRef ? await transaction.get(vendorRef) : undefined;
        if (!recordSnapshot.exists) throw new Error("RECORD_NOT_FOUND");
        if (vendorRef && !vendorSnapshot?.exists) throw new Error("VENDOR_NOT_FOUND");
        if (vendorSnapshot?.data()?.deleting === true) throw new Error("VENDOR_DELETING");
        transaction.update(recordRef, {
          vendorId: update.vendorId || FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      return Response.json({ success: true });
    }

    const recordRef = db.doc(`shops/${uid}/services/${update.recordId}`);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(recordRef);
      if (!snapshot.exists) throw new Error("RECORD_NOT_FOUND");
      const record = snapshot.data()!;
      if (record.status === "Returned" && !update.reopen) throw new Error("JOB_ALREADY_RETURNED");
      if (update.reopen && (record.status !== "Returned" || update.status === "Returned")) {
        throw new Error("INVALID_REOPEN");
      }
      const patch: Record<string, unknown> = {
        status: update.status,
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (update.status === "Ready") patch.readyAt = new Date().toISOString();
      if (update.reopen) {
        patch.returnOutcome = FieldValue.delete();
        patch.deliveryOutDate = FieldValue.delete();
        patch.deliveryOutPerson = FieldValue.delete();
        patch.deliveryOutStaff = FieldValue.delete();
        patch.deliveryOutStaffId = FieldValue.delete();
        patch.deliveryRemarks = FieldValue.delete();
        if (update.status !== "Ready") patch.readyAt = FieldValue.delete();
        if (record.returnOutcome === "Not repaired") {
          patch.refunds = [];
          patch.refundAmount = FieldValue.delete();
          patch.serviceAmount = 0;
          patch.tax = 0;
          patch.finalAmount = 0;
          const recordedPayments = Array.isArray(record.payments)
            ? record.payments as Array<{ id?: string }>
            : [];
          for (const payment of recordedPayments) {
            if (payment.id) transaction.delete(db.doc(`shops/${uid}/payments/${payment.id}`));
          }
          patch.payments = [];
          patch.paymentStatus = "Unpaid";
        }
      }
      if (update.status === "Returned") {
        const notRepaired = update.returnOutcome === "Not repaired";
        if ((!notRepaired && record.status !== "Ready") || !update.deliveryOutDate || !update.deliveryOutPerson) {
          throw new Error("HANDOVER_DETAILS_REQUIRED");
        }
        patch.deliveryOutDate = update.deliveryOutDate;
        patch.deliveryOutPerson = update.deliveryOutPerson;
        patch.deliveryOutStaff = actor.username;
        patch.deliveryOutStaffId = actor.uid;
        patch.deliveryRemarks = update.deliveryRemarks ?? "";
        if (notRepaired) {
          const existingRefunds = Array.isArray(record.refunds)
            ? record.refunds as Array<{ id: string; amount: number; date: string; notes?: string }>
            : [];
          const received = sumPayments(Array.isArray(record.payments) ? record.payments as Array<{ amount: number }> : []);
          const alreadyRefunded = sumPayments(existingRefunds);
          const refundAmount = rounded(update.refundAmount ?? 0);
          if (refundAmount > received - alreadyRefunded) throw new Error("REFUND_EXCEEDS_ADVANCE");
          const refunds = [...existingRefunds];
          if (refundAmount > 0) refunds.push({
            id: randomUUID(), amount: refundAmount, date: new Date().toISOString(),
            notes: "Advance refunded — product not repaired",
          });
          patch.refunds = refunds;
          patch.returnOutcome = "Not repaired";
          patch.serviceAmount = 0;
          patch.tax = 0;
          patch.finalAmount = 0;

          // A device returned unrepaired is not a completed paid service.
          // Remove its payment entries from both the service record and payment ledger.
          const recordedPayments = Array.isArray(record.payments)
            ? record.payments as Array<{ id?: string; amount: number }>
            : [];
          for (const payment of recordedPayments) {
            if (payment.id) {
              transaction.delete(db.doc(`shops/${uid}/payments/${payment.id}`));
            }
          }
          patch.payments = [];
          patch.paymentStatus = "Unpaid";
        } else {
          patch.returnOutcome = "Repaired";
          if (update.serviceAmount !== undefined) {
            if (update.serviceAmount < Number(record.discount ?? 0)) throw new Error("SERVICE_CHARGE_BELOW_DISCOUNT");
            const paid = sumPayments(Array.isArray(record.payments) ? record.payments as Array<{ amount: number }> : []);
            const serviceAmount = rounded(update.serviceAmount);
            const tax = rounded(update.tax ?? Number(record.tax ?? 0));
            if (serviceAmount - Number(record.discount ?? 0) + tax > paid) throw new Error("SERVICE_BALANCE_DUE");
            patch.serviceAmount = serviceAmount;
            patch.tax = tax;
            patch.finalAmount = rounded(serviceAmount - Number(record.discount ?? 0) + tax);
          }
        }
        const history = Array.isArray(record.deliveryHistory) ? record.deliveryHistory : [];
        patch.deliveryHistory = [...history, {
          date: update.deliveryOutDate,
          person: update.deliveryOutPerson,
          staff: actor.username,
          staffId: actor.uid,
          remarks: update.deliveryRemarks ?? "",
        }];
      }
      transaction.update(recordRef, patch);
      transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
        type: `SERVICE_${update.status.toUpperCase().replaceAll(" ", "_")}`,
        relatedType: "SERVICE",
        relatedDocumentId: update.recordId,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: actor.uid,
      });
    });
    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "RECORD_NOT_FOUND") return responseError("That record could not be found.", 404);
    if (message === "PAYMENT_EXISTS") return responseError("This payment has already been recorded.", 409);
    if (message === "PAYMENT_EXCEEDS_BALANCE") return responseError("Payment cannot exceed the remaining balance.", 400);
    if (message === "HANDOVER_DETAILS_REQUIRED") return responseError("A ready job and delivery person are required before handover.", 400);
    if (message === "REFUND_EXCEEDS_ADVANCE") return responseError("Refund cannot exceed the unrefunded advance amount.", 400);
    if (message === "SERVICE_CHARGE_BELOW_DISCOUNT") return responseError("Service charge cannot be less than the discount.", 400);
    if (message === "SERVICE_BALANCE_DUE") return responseError("The service charge cannot exceed payments already received.", 400);
    if (message === "JOB_ALREADY_RETURNED") return responseError("This service job has already been returned.", 409);
    if (message === "INVALID_REOPEN") return responseError("Choose an active status when reopening a delivered service job.", 400);
    if (message === "VENDOR_NOT_FOUND") return responseError("The selected service vendor could not be found.", 400);
    if (message === "VENDOR_DELETING") return responseError("This service vendor is being deleted. Select another vendor.", 409);
    console.error("Trusted record update failed.", error);
    return responseError("The record could not be updated. Check Firebase Admin setup and try again.", 500);
  }
}

export async function DELETE(request: Request) {
  let actor;
  try { actor = await authenticatedActor(request); }
  catch { return responseError("Server-side Firebase Admin credentials are not configured.", 503); }
  if (!actor) return responseError("Sign in is required.", 401);

  let raw: unknown;
  try { raw = await request.json(); }
  catch { return responseError("Request body must be valid JSON.", 400); }
  const parsed = deleteSchema.safeParse(raw);
  if (!parsed.success) return responseError(parsed.error.issues[0]?.message ?? "Invalid delete request.", 400);
  if (!actorHasAccess(actor, parsed.data.kind, "edit")) return responseError("You do not have edit access to this module.", 403);

  try {
    const uid = actor.shopId;
    const db = adminDatabase();
    const { kind, recordId } = parsed.data;
    const recordRef = db.doc(`shops/${uid}/${kind}/${recordId}`);

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(recordRef);
      if (!snapshot.exists) throw new Error("RECORD_NOT_FOUND");
      const record = snapshot.data()!;

      const payments = Array.isArray(record.payments) ? record.payments as Array<{ id?: string }> : [];
      for (const payment of payments) {
        if (payment.id) {
          transaction.delete(db.doc(`shops/${uid}/payments/${payment.id}`));
        }
      }

      transaction.delete(recordRef);
      transaction.create(db.doc(`shops/${uid}/activityLogs/${randomUUID()}`), {
        type: kind === "sales" ? "SALE_DELETED" : "SERVICE_DELETED",
        relatedType: kind === "sales" ? "SALE" : "SERVICE",
        relatedDocumentId: recordId,
        customerName: record.customerName || "",
        createdAt: FieldValue.serverTimestamp(),
        createdBy: actor.uid,
      });
    });

    return Response.json({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "RECORD_NOT_FOUND") {
      return responseError("That record could not be found.", 404);
    }
    console.error("Trusted record deletion failed.", error);
    return responseError("The record could not be deleted.", 500);
  }
}
