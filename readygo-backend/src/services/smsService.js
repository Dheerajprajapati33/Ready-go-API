/**
 * SMS Service for Deus Creation Gateway
 * Approved DLT Template ID: 1707165538475778811
 * Template Message: "Dear Customer Your verification code is {#var#} Regards Rohi"
 */
export async function sendOtpSms(phone, otp) {
  try {
    const rawDigits = phone.toString().replace(/\D/g, "");
    // Extract 10-digit mobile number for Indian SMS gateway
    const mobile = rawDigits.length >= 10 ? rawDigits.slice(-10) : rawDigits;

    const apiUrl = process.env.SMS_API_URL || "http://sms.deuscreation.com/sms-panel/api/http/index.php";
    const username = process.env.SMS_USERNAME || "Duesdemo";
    const apikey = process.env.SMS_API_KEY || "56AD4-D6950";
    const sender = process.env.SMS_SENDER || "ROHIPA";
    const route = process.env.SMS_ROUTE || "OTP";
    const templateId = process.env.SMS_TEMPLATE_ID || "1707165538475778811";

    const message = `Dear Customer Your verification code is ${otp} Regards Rohi`;

    const params = new URLSearchParams();
    params.append("username", username);
    params.append("apikey", apikey);
    params.append("apirequest", "Text");
    params.append("sender", sender);
    params.append("mobile", mobile);
    params.append("message", message);
    params.append("route", route);
    params.append("TemplateID", templateId);
    params.append("format", "JSON");

    console.log(`[SMS Service] Sending real SMS OTP to ${mobile.slice(0, 2)}******${mobile.slice(-2)}...`);

    const response = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString(),
      signal: AbortSignal.timeout(8000)
    });

    const data = await response.json();
    console.log("[SMS Service Gateway Response]:", data);
    return { success: true, data };
  } catch (error) {
    console.error("[SMS Service Error]:", error.message);
    return { success: false, error: error.message };
  }
}

