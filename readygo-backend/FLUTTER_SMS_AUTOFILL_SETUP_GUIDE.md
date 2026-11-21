# ReadyGo - Flutter SMS OTP & Auto-Fill Integration Guide 📱⚡

Yeh guide Frontend (Flutter) developer ke liye step-by-step complete documentation hai taaki wo **ReadyGo Mobile App (Rider & Driver)** me:
1. SMS OTP send aur verify API integrate kar sakein.
2. **SMS Auto-Fill (Auto-Read OTP)** setup kar sakein taaki SMS aate hi user ko manually code type na karna pade.
3. Google Play Store / Apple App Store ki compliance follow karein (bina kisi risky SMS permission ke).

---

## 📌 Architecture & Auto-Fill Workflow

```
+-----------------------------------------------------------------------------------+
|                               FLUTTER MOBILE APP                                  |
+-----------------------------------------------------------------------------------+
   1. User Mobile Number enter karta hai (e.g. 9876543210)
   2. Frontend API call karta hai: POST /api/v1/auth/otp/send
   3. Backend -> Deus Creation SMS Gateway -> Telecom Network
   4. User ke phone par SMS deliver hota hai:
      "Dear Customer Your verification code is 482910 Regards Rohi"
   5. [AUTO-FILL]:
      - Android: Google SMS User Consent popup ("Allow ReadyGo to autofill code?")
      - iOS: Keyboard QuickType bar me OTP auto-suggest hota hai
   6. 6-digit OTP Pin field me auto-fill ho jata hai
   7. Frontend automatically call karta hai: POST /api/v1/auth/otp/verify
   8. Tokens (accessToken & refreshToken) secure storage me save hote hain
```

---

## 🛡️ Play Store Policy & Permissions Warning (Very Important!)

> [!IMPORTANT]
> **Android me `READ_SMS` ya `RECEIVE_SMS` permission KABHI BHI add mat karna.**  
> Google Play Store un apps ko reject ya ban kar deta hai jo SMS permission mangti hain.  
> Hum **Google Play Services (SMS User Consent API)** use karenge, jisme:
> - **Zero SMS Permission** chahiye hoti hai (`AndroidManifest.xml` bilkul clean rehta hai).
> - Google Play Store par 100% smoothly approve hota hai.

---

## 📦 Step 1: Dependencies (`pubspec.yaml`)

Apne Flutter project ke `pubspec.yaml` me ye recommended packages add karein:

```yaml
dependencies:
  flutter:
    sdk: flutter

  # OTP Input UI & Auto-fill Support (Industry Standard)
  pinput: ^5.0.0

  # Google SMS User Consent & Retriever API
  sms_autofill: ^2.4.0

  # HTTP Client
  http: ^1.2.2  # ya dio: ^5.7.0

  # Token Secure Storage
  flutter_secure_storage: ^9.2.2
```

Command run karein:
```bash
flutter pub get
```

---

## ⚙️ Step 2: Platform Configuration

### Android Configuration (`android/app/build.gradle`)
Ensure karein ki `minSdkVersion` kam se kam **21** ho:

```groovy
android {
    defaultConfig {
        minSdkVersion 21
        targetSdkVersion 34
    }
}
```

*Note: `AndroidManifest.xml` me koi bhi `<uses-permission android:name="android.permission.READ_SMS"/>` add **nahi** karna hai.*

---

### iOS Configuration
iOS me SMS autofill ke liye kisi external plugin ya setting ki zaroorat nahi hoti. iOS keyboard automatically `oneTimeCode` ko read kar leta hai jab `Pinput` ya `TextField` me `AutofillHints.oneTimeCode` enabled ho.

---

## 📡 Step 3: Backend API Endpoints Reference

### 1. Send OTP
* **Rider URL:** `POST http://<YOUR_BACKEND_IP>:5000/api/v1/auth/otp/send`
* **Driver URL:** `POST http://<YOUR_BACKEND_IP>:5000/api/v1/driver/auth/otp/send`
* **Headers:** `Content-Type: application/json`
* **Request Body:**
  ```json
  {
    "countryCode": "+91",
    "phone": "9876543210",
    "purpose": "login"
  }
  ```
* **Success Response (200 OK):**
  ```json
  {
    "success": true,
    "message": "OTP sent",
    "data": {
      "phone": "+919876543210",
      "expiresInSeconds": 300
    }
  }
  ```

---

### 2. Verify OTP
* **Rider URL:** `POST http://<YOUR_BACKEND_IP>:5000/api/v1/auth/otp/verify`
* **Driver URL:** `POST http://<YOUR_BACKEND_IP>:5000/api/v1/driver/auth/otp/verify`
* **Headers:** `Content-Type: application/json`
* **Request Body:**
  ```json
  {
    "countryCode": "+91",
    "phone": "9876543210",
    "otp": "482910",
    "deviceId": "flutter_device_unique_id"
  }
  ```
* **Success Response (200 OK):**
  ```json
  {
    "success": true,
    "message": "Login successful",
    "data": {
      "accessToken": "eyJhbGciOi...",
      "refreshToken": "eyJhbGciOi...",
      "isNewUser": false,
      "user": {
        "id": "6729e4...",
        "phone": "+919876543210",
        "role": "rider",
        "profileCompleted": false
      }
    }
  }
  ```

---

## 💻 Step 4: Complete Flutter Implementation (Copy-Paste Ready)

Ye complete `OtpVerificationScreen.dart` hai jisme:
- Auto-fill listener integrated hai.
- Resend countdown timer (60s) hai.
- Beautiful Pin boxes (Pinput) hain.
- Auto-submit feature hai jab 6 digit fill ho jayein.

```dart
import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:pinput/pinput.dart';
import 'package:sms_autofill/sms_autofill.dart';

class OtpVerificationScreen extends StatefulWidget {
  final String phone;
  final String countryCode;
  final bool isDriver; // true for Driver, false for Rider

  const OtpVerificationScreen({
    Key? key,
    required this.phone,
    this.countryCode = "+91",
    this.isDriver = false,
  }) : super(key: key);

  @override
  State<OtpVerificationScreen> createState() => _OtpVerificationScreenState();
}

class _OtpVerificationScreenState extends State<OtpVerificationScreen> with CodeAutoFill {
  final TextEditingController _pinController = TextEditingController();
  final FocusNode _pinFocusNode = FocusNode();

  bool _isLoading = false;
  int _resendCountdown = 60;
  Timer? _timer;

  // Change this to your server IP/Domain
  final String baseUrl = "http://10.0.2.2:5000/api/v1"; // 10.0.2.2 for Android Emulator, localhost for iOS simulator

  @override
  void initState() {
    super.initState();
    // 1. Start SMS Autofill listener
    listenForCode();
    // 2. Start 60-second resend countdown timer
    _startCountdown();
  }

  // Callback triggered when SMS is detected by Google SMS User Consent
  @override
  void codeUpdated() {
    if (code != null && code!.isNotEmpty) {
      setState(() {
        _pinController.text = code!;
      });
      // Auto verify when OTP is received
      if (code!.length == 6) {
        _verifyOtp(code!);
      }
    }
  }

  void _startCountdown() {
    setState(() => _resendCountdown = 60);
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (_resendCountdown > 0) {
        setState(() => _resendCountdown--);
      } else {
        timer.cancel();
      }
    });
  }

  @override
  void dispose() {
    cancel(); // Stop SMS listener
    _timer?.cancel();
    _pinController.dispose();
    _pinFocusNode.dispose();
    super.dispose();
  }

  // API Call: Verify OTP
  Future<void> _verifyOtp(String otp) async {
    if (otp.length != 6) return;

    setState(() => _isLoading = true);

    final endpoint = widget.isDriver
        ? "$baseUrl/driver/auth/otp/verify"
        : "$baseUrl/auth/otp/verify";

    try {
      final response = await http.post(
        Uri.parse(endpoint),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "countryCode": widget.countryCode,
          "phone": widget.phone,
          "otp": otp,
          "deviceId": "flutter_device_01",
        }),
      );

      final data = jsonDecode(response.body);

      if (response.statusCode == 200 && data['success'] == true) {
        final accessToken = data['data']['accessToken'];
        final refreshToken = data['data']['refreshToken'];
        final isNewUser = data['data']['isNewUser'];

        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text("Login Successful!"), backgroundColor: Colors.green),
        );

        // TODO: Save tokens in flutter_secure_storage and navigate to Home Screen
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(data['message'] ?? "Invalid OTP, please try again"),
            backgroundColor: Colors.red,
          ),
        );
        _pinController.clear();
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text("Error: ${e.toString()}"), backgroundColor: Colors.red),
      );
    } finally {
      setState(() => _isLoading = false);
    }
  }

  // API Call: Resend OTP
  Future<void> _resendOtp() async {
    if (_resendCountdown > 0) return;

    setState(() => _isLoading = true);

    final endpoint = widget.isDriver
        ? "$baseUrl/driver/auth/otp/send"
        : "$baseUrl/auth/otp/send";

    try {
      final response = await http.post(
        Uri.parse(endpoint),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "countryCode": widget.countryCode,
          "phone": widget.phone,
          "purpose": "login",
        }),
      );

      final data = jsonDecode(response.body);
      if (response.statusCode == 200 && data['success'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text("OTP Resent Successfully!"), backgroundColor: Colors.green),
        );
        _startCountdown();
        listenForCode(); // Re-listen for the new SMS
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(data['message'] ?? "Failed to resend OTP")),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text("Network error: $e")),
      );
    } finally {
      setState(() => _isLoading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Custom Pinput Theme
    final defaultPinTheme = PinTheme(
      width: 50,
      height: 56,
      textStyle: const TextStyle(
        fontSize: 22,
        fontWeight: FontWeight.bold,
        color: Colors.black,
      ),
      decoration: BoxDecoration(
        color: Colors.grey.shade100,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: Colors.grey.shade300),
      ),
    );

    final focusedPinTheme = defaultPinTheme.copyWith(
      decoration: defaultPinTheme.decoration!.copyWith(
        border: Border.all(color: Colors.amber.shade700, width: 2),
      ),
    );

    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        title: Text(widget.isDriver ? "Driver Verification" : "Rider Verification"),
        backgroundColor: Colors.white,
        elevation: 0,
        foregroundColor: Colors.black,
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24.0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              const SizedBox(height: 30),
              const Text(
                "Enter Verification Code",
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 10),
              Text(
                "We sent a 6-digit code to ${widget.countryCode} ${widget.phone}",
                style: TextStyle(color: Colors.grey.shade600, fontSize: 14),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 40),

              // Pinput with iOS Autofill & Android SMS Auto-Fill
              Pinput(
                length: 6,
                controller: _pinController,
                focusNode: _pinFocusNode,
                autofocus: true,
                defaultPinTheme: defaultPinTheme,
                focusedPinTheme: focusedPinTheme,
                androidSmsAutofillMethod: AndroidSmsAutofillMethod.smsUserConsentApi,
                onCompleted: (pin) => _verifyOtp(pin),
              ),

              const SizedBox(height: 30),

              // Verify Button
              SizedBox(
                width: double.infinity,
                height: 50,
                child: ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.black,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                  onPressed: _isLoading ? null : () => _verifyOtp(_pinController.text),
                  child: _isLoading
                      ? const CircularProgressIndicator(color: Colors.white)
                      : const Text(
                          "Verify & Proceed",
                          style: TextStyle(color: Colors.white, fontSize: 16),
                        ),
                ),
              ),

              const SizedBox(height: 25),

              // Resend OTP Counter
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    "Didn't receive the code? ",
                    style: TextStyle(color: Colors.grey.shade600),
                  ),
                  GestureDetector(
                    onTap: _resendCountdown == 0 && !_isLoading ? _resendOtp : null,
                    child: Text(
                      _resendCountdown > 0
                          ? "Resend in ${_resendCountdown}s"
                          : "Resend Code",
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        color: _resendCountdown > 0 ? Colors.grey : Colors.amber.shade800,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
```

---

## 🔍 How SMS User Consent Works on Real Devices

1. Jab backend se SMS deliver hota hai:
   `Dear Customer Your verification code is 482910 Regards Rohi`
2. **Android:** Google Play Services ek native bottom sheet dialog dikhata hai:
   > **"Autofill code 482910 for ReadyGo?"**
   > [Deny] [Allow]
3. Jaise hi user **"Allow"** tap karta hai, OTP 6 boxes mein instantly fill ho jata hai aur verify request chali jati hai.
4. **iOS:** Apple keyboard ke top suggestion bar par `482910` dikhta hai; 1 tap karte hi fill ho jata hai.

Is method ka sabse bada faayda yeh hai ki:
- **Koi special App Hash DLT SMS me register nahi karwana padta.**
- **Google Play Store / Apple Store bina kisi permission issue ke approve karta hai.**

