import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { canEditOrders, parseDeliveryFee } from "@/lib/order-options";
import { orderItemsWeight } from "@/lib/onway-quote";
import { sendOrderSms } from "@/lib/sms";

function findTracking(v: any): string | null {
  if (!v) return null;

  if (typeof v === "string") {
    const m = v.match(
      /(?:tracking|trackingnumber|barcode)[^A-Za-z0-9]*([A-Za-z0-9-]{5,})/i
    );

    return m?.[1] || null;
  }

  if (Array.isArray(v)) {
    for (const x of v) {
      const r = findTracking(x);
      if (r) return r;
    }

    return null;
  }

  if (typeof v === "object") {
    for (const k of [
      "tracking",
      "trackingnumber",
      "tracking_number",
      "trackingNumber",
      "barcode",
    ]) {
      if (v[k]) {
        return String(v[k]);
      }
    }

    for (const x of Object.values(v)) {
      const r = findTracking(x);

      if (r) {
        return r;
      }
    }
  }

  return null;
}

export async function POST(req: NextRequest) {
  let receivedTracking: string | null = null;
  try {
    const auth = req.headers.get("authorization") || "";

    if (!auth.startsWith("Bearer ")) {
      return NextResponse.json(
        {
          error: "ავტორიზაცია ვერ დადასტურდა.",
        },
        {
          status: 401,
        }
      );
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

    const c = createClient(url, anon, {
      global: {
        headers: {
          Authorization: auth,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const {
      data: { user },
      error: ue,
    } = await c.auth.getUser(auth.slice(7));

    if (ue || !user) {
      return NextResponse.json(
        {
          error: "სესია დასრულებულია.",
        },
        {
          status: 401,
        }
      );
    }

    const { data: profile, error: profileError } = await c
      .from("profiles").select("role,active").eq("id", user.id).single();
    if (profileError || !profile || profile.active !== true || !canEditOrders(profile.role)) {
      return NextResponse.json({ error: "OnWay-ში გაგზავნის უფლება არ გაქვთ." }, { status: 403 });
    }

    const { orderId, resend } = await req.json();

    if (!orderId) {
      return NextResponse.json(
        {
          error: "შეკვეთის ID არ არის მითითებული.",
        },
        {
          status: 400,
        }
      );
    }

    const { data: o, error: oe } = await c
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .single();

    if (oe || !o) {
      return NextResponse.json(
        {
          error:
            "შეკვეთაზე წვდომა არ გაქვს ან შეკვეთა ვერ მოიძებნა.",
        },
        {
          status: 403,
        }
      );
    }

    if (profile.role === "operator" && o.created_by !== user.id && (o as any).source !== "nexo.ge") {
      return NextResponse.json({ error: "შეკვეთაზე წვდომა არ გაქვთ." }, { status: 403 });
    }
    if (o.delivery_method !== "onway") {
      return NextResponse.json({ error: "ეს შეკვეთა OnWay-ით არ იგზავნება. თუ მიწოდების მეთოდი ახლახან შეცვალე, ჯერ დააჭირე „ცვლილებების შენახვას“." }, { status: 400 });
    }

    // Re-sending is allowed for admins any time and for the operator who created the order
    // during the first 24 hours. The new tracking code then replaces the old one.
    const resending = resend === true && !!o.tracking_code;
    if (resending) {
      if (["delivered", "cancelled"].includes(String(o.status))) {
        return NextResponse.json({ error: "ჩაბარებული ან გაუქმებული შეკვეთა ხელახლა ვერ გაიგზავნება." }, { status: 409 });
      }
      if (profile.role === "operator" && Date.now() - new Date(o.created_at).getTime() > 24 * 3600 * 1000) {
        return NextResponse.json({ error: "შეკვეთის დაფიქსირებიდან 24 საათი გავიდა; ხელახლა გაგზავნა მხოლოდ ადმინს შეუძლია." }, { status: 403 });
      }
    }

    if (o.tracking_code && !resending) {
      return NextResponse.json(
        {
          error:
            "ამ შეკვეთას უკვე აქვს Tracking კოდი და ხელახლა არ გაიგზავნა.",
        },
        {
          status: 409,
        }
      );
    }

    // Orders from the shop (nexo.ge) have no creator: the person who presses send is the sender on OnWay.
    const senderId = o.created_by || user.id;
    const { data: creator } = await c
      .from("profiles")
      .select("full_name,phone")
      .eq("id", senderId)
      .single();

    if (!creator?.phone) {
      return NextResponse.json(
        {
          error:
            (o.created_by ? "შეკვეთის გამფორმებელი ოპერატორის ტელეფონის ნომერი" : "შენი ტელეფონის ნომერი") + " არ არის მითითებული Employees გვერდზე.",
        },
        {
          status: 400,
        }
      );
    }

    if (!creator?.full_name?.trim()) {
      return NextResponse.json(
        {
          error:
            (o.created_by ? "შეკვეთის გამფორმებელი ოპერატორის სახელი" : "შენი სახელი") + " არ არის მითითებული Employees გვერდზე.",
        },
        {
          status: 400,
        }
      );
    }

    const { data: items, error: ie } = await c
      .from("order_items")
      .select(
        "product_name,variant_name,quantity,weight_kg"
      )
      .eq("order_id", orderId);

    if (ie || !items?.length) {
      return NextResponse.json(
        {
          error: "შეკვეთაში პროდუქტები ვერ მოიძებნა.",
        },
        {
          status: 400,
        }
      );
    }

    if (
      !o.customer_city_id ||
      !o.customer_city ||
      !o.customer_name ||
      !o.customer_phone ||
      !o.customer_address
    ) {
      return NextResponse.json(
        {
          error:
            "მომხმარებლის ქალაქი/რეგიონი, სახელი, ტელეფონი და მისამართი სავალდებულოა.",
        },
        {
          status: 400,
        }
      );
    }

    // Real weight of the products (kg x quantity). No 1 kg default: a missing weight
    // would send a wrong shipment, so the order is not sent until it is filled in.
    const { weight, missing } = orderItemsWeight(items);

    if (weight === null) {
      return NextResponse.json(
        {
          error:
            "OnWay-ში გასაგზავნად ყველა პროდუქტს წონა უნდა ჰქონდეს. წონა არ აქვს: " +
            (missing.join(", ") || "პროდუქტები") +
            ". შეავსეთ წონა პროდუქტების გვერდზე და სცადეთ ხელახლა.",
        },
        {
          status: 400,
        }
      );
    }

    const username = process.env.ONWAY_API_USERNAME;
    const key = process.env.ONWAY_API_KEY;

    if (!username || !key) {
      return NextResponse.json(
        {
          error:
            "Vercel-ში ONWAY_API_USERNAME ან ONWAY_API_KEY არ არის დამატებული.",
        },
        {
          status: 500,
        }
      );
    }

    const payment = Number(
      process.env.ONWAY_PAYMENT || 3
    );

    const payer = Number(
      process.env.ONWAY_PAYER || 3
    );

    const detail = items
      .map(
        (i: any) =>
          `${i.product_name}${
            i.variant_name
              ? ` — ${i.variant_name}`
              : ""
          } x${i.quantity}`
      )
      .join(", ");

    // A re-sent shipment gets a suffix (NEXO-127-2, -3, ...) so OnWay sees a new reference
    // and the team can tell at a glance that it was sent more than once.
    let orderRef = `NEXO-${o.order_number}`;
    if (resending) {
      const { count } = await c.from("order_activity").select("id", { count: "exact", head: true })
        .eq("order_id", orderId).eq("action", "tracking_changed").not("old_value", "is", null).neq("old_value", "");
      orderRef += `-${2 + (count || 0)}`;
    }

    const payload = {
      username,
      key,

      from_city:
        process.env.ONWAY_FROM_CITY ||
        "თბილისი",

      from_name:
        process.env.ONWAY_FROM_NAME ||
        "Nexo.Ge",

      from_phone: String(creator.phone),

      from_address:
        process.env.ONWAY_FROM_ADDRESS ||
        "ბერი გაბრიელ სალოსის 17",

      from_company:
        process.env.ONWAY_FROM_COMPANY ||
        "Nexo.Ge",

      to_city_id: Number(o.customer_city_id),

      to_name: o.customer_name,
      to_phone: o.customer_phone,
      to_address: o.customer_address,

      services: [],

      payment,
      payer,

      spo: 0,

      order_price:
        o.payment_type === "cod"
          ? Number(o.total || 0)
          : 0,

      weight: Math.max(0.01, weight),

      // Each Nexo order is handed over as one package.
      quantity: 1,

      service_level: 1,

      order_number: orderRef,

      order_detail: [
        detail,
        o.customer_comment,
      ]
        .filter(Boolean)
        .join(" | ")
        .concat(
          ` (${creator.full_name.trim()})`
        )
        .slice(0, 500),

      brittle: 0,

      receiver_shipprice_pay: 0,

      additional_information: "",
    };

    const proxySecret =
      process.env.NEXO_PROXY_SECRET;

    if (!proxySecret) {
      return NextResponse.json(
        {
          error:
            "NEXO_PROXY_SECRET არ არის დამატებული.",
        },
        {
          status: 500,
        }
      );
    }

    const r = await fetch(
      "https://onway-api.nexo.ge/onway/send",
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${proxySecret}`,
        },

        body: JSON.stringify(payload),

        cache: "no-store",
      }
    );

    const text = await r.text();

    let data: any = text;

    try {
      data = JSON.parse(text);
    } catch {
      // თუ JSON არაა, ტექსტურ პასუხს ვინარჩუნებთ.
    }

    if (!r.ok) {
      return NextResponse.json(
        {
          error:
            "OnWay API-მ დააბრუნა შეცდომა.",
          details: data,
        },
        {
          status: 502,
        }
      );
    }

    const tracking = findTracking(data);
    const low =
      typeof data === "string"
        ? data.toLowerCase()
        : JSON.stringify(data).toLowerCase();
    const looksLikeError = low.includes("error") || low.includes("შეცდომ");
    const isObject = data !== null && typeof data === "object" && !Array.isArray(data);
    // Only explicit error fields reject a response that already carries a tracking
    // code. A stray "error" inside a name/comment must not discard a real shipment.
    const explicitError = isObject &&
      (!!data.error || !!data.errors || data.success === false || data.status === "error");

    if (explicitError || (looksLikeError && (!isObject || !tracking))) {
      return NextResponse.json(
        {
          error:
            "OnWay-მ შეკვეთა არ მიიღო.",
          details: data,
        },
        {
          status: 502,
        }
      );
    }

    if (!tracking) {
      return NextResponse.json(
        {
          error:
            "OnWay-მ შეკვეთა მიიღო, მაგრამ Tracking კოდი ვერ ამოვიკითხეთ. ხელახლა ნუ გააგზავნი.",
          details: data,
        },
        {
          status: 502,
        }
      );
    }

    receivedTracking = tracking;
    const shippingFee = parseDeliveryFee(data?.shipping_amount);
    // Server-only credentials: browser users cannot call this RPC. The RPC
    // validates the authenticated actor again and locks the order while saving.
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const smsClient = serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
    const sms = smsClient ? await sendOrderSms(smsClient, String(orderId), "onway", tracking, resending) : { sent: false, reason: "no_service_key" };
    if (serviceKey) {
      const server = createClient(url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: recorded, error: recordError } = await server.rpc(resending ? "nexo_record_onway_resend" : "nexo_record_onway_result", {
        p_order_id: String(orderId), p_actor: user.id,
        p_tracking: tracking, p_delivery_fee: shippingFee,
      });
      if (!recordError && recorded) {
        return NextResponse.json({ ok: true, tracking, onway: data, sms });
      }
    }

    if (resending) {
      return NextResponse.json({
        error: "OnWay-ში ხელახლა გაიგზავნა, მაგრამ ახალი Tracking Nexo-ში ვერ შეინახა. ხელახლა ნუ გააგზავნით; ახალი Tracking: " + tracking +
          ". შეიყვანეთ ხელით თრექინგის ველში. (ბაზაში გაუშვით 202611020001 მიგრაცია, თუ ეს ჯერ არ გაგიკეთებიათ.)",
        tracking,
      }, { status: 500 });
    }

    // Compatibility fallback if the server RPC is not yet configured. Keep the
    // caller's RLS/trigger protections and never overwrite an existing tracking.
    function initialOrderUpdate(patch: Record<string, unknown>) {
      let query = c.from("orders").update(patch).eq("id", orderId).eq("delivery_method", "onway");
      query = o.tracking_code === null
        ? query.is("tracking_code", null) : query.eq("tracking_code", o.tracking_code);
      return query.select("id").single();
    }
    const trackingPatch = { tracking_code: tracking, status: "shipping" };
    const { data: saved, error: up } = await initialOrderUpdate({
        ...trackingPatch,
        ...(shippingFee === null ? {} : { delivery_fee: shippingFee }),
      });

    // Retry only the database write, never the courier submission. Older
    // operator policies/triggers may reject a fee update while allowing tracking.
    if ((up || !saved) && shippingFee !== null) {
      const { data: fallback, error: fallbackError } = await initialOrderUpdate(trackingPatch);
      if (!fallbackError && fallback) {
        return NextResponse.json({ ok: true, tracking, onway: data, sms,
          warning: "Tracking შენახულია, მაგრამ მიტანის საფასური ვერ შეინახა. Admin-მა შეასწოროს საფასური; ხელახლა ნუ გააგზავნით." });
      }
    }

    if (up || !saved) {
      return NextResponse.json(
        {
          error:
            "OnWay-ში გაიგზავნა, მაგრამ Tracking/სტატუსი Nexo-ში ვერ შეინახა: " +
            (up?.message || "ჩანაწერის განახლება ვერ დადასტურდა.") + " ხელახლა ნუ გააგზავნით; შეინახეთ დაბრუნებული Tracking კოდი.",
          tracking,
        },
        {
          status: 500,
        }
      );
    }

    return NextResponse.json({
      ok: true,
      tracking,
      onway: data,
      sms,
    });
  } catch (e: any) {
    return NextResponse.json(
      {
        ...(receivedTracking ? { tracking: receivedTracking } : {}),
        error: receivedTracking
          ? "OnWay-ში გაიგზავნა, მაგრამ შენახვა ვერ დადასტურდა. ხელახლა ნუ გააგზავნით; შეინახეთ Tracking კოდი: " + receivedTracking
          :
          e?.message ||
          "OnWay-ში გაგზავნა ვერ მოხერხდა.",
      },
      {
        status: 500,
      }
    );
  }
}
