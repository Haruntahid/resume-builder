import express from "express";
import multer from "multer";
import pdfParse from "pdf-parse";
import Resume from "../models/Resume.js";
import User from "../models/User.js";
import { getAuth } from "firebase-admin/auth";
import { getApps } from "firebase-admin/app";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB for PDFs
  },
});

// Helper function to parse resume text without AI (basic regex-based extraction)
const parseResumeWithoutAI = (text) => {
  const emailMatch = text.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
  const phoneMatch = text.match(/(\+?\d{1,3}[\s-]?)?\d{10,14}/);

  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const name = lines[0] && lines[0].length < 40 ? lines[0] : "";

  const skillKeywords = [
    "javascript",
    "react",
    "node",
    "python",
    "java",
    "mongodb",
    "sql",
    "html",
    "css",
    "firebase",
  ];

  const skills = skillKeywords.filter((skill) =>
    text.toLowerCase().includes(skill)
  );

  return {
    name,
    email: emailMatch ? emailMatch[0] : "",
    phone: phoneMatch ? phoneMatch[0] : "",
    summary: "",
    experience: [],
    education: [],
    skills,
  };
};

// Experience and education schemas for parsing
router.post("/v1/pdf/parse", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    const pdfData = await pdfParse(req.file.buffer);
    const text = pdfData.text;

    const parsedData = parseResumeWithoutAI(text);

    return res.status(200).json({
      message: "PDF parsed successfully",
      data: parsedData,
    });
  } catch (error) {
    console.error("PDF parse error:", error);
    return res.status(500).json({
      message: "Failed to parse PDF",
      error: error.message,
    });
  }
});

// Image upload with 1MB limit
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 1 * 1024 * 1024, // 1MB max
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed"));
    }
  },
});

// Helper function to call Gemini REST API
const callGeminiAPI = async (prompt) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: prompt,
              },
            ],
          },
        ],
      }),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Gemini API error: ${error}`);
  }

  const data = await response.json();

  if (!data.candidates || !data.candidates[0] || !data.candidates[0].content) {
    throw new Error("Invalid response from Gemini API");
  }

  return data.candidates[0].content.parts[0].text;
};

// Helper to check if Firebase is initialized
const ensureFirebaseInitialized = () => {
  if (getApps().length === 0) {
    throw new Error(
      "Firebase Admin is not initialized. Check server logs for initialization errors."
    );
  }
};

// Verify token middleware
const verifyToken = async (req, res, next) => {
  try {
    ensureFirebaseInitialized();

    const token = req.headers.authorization?.split("Bearer ")[1];

    if (!token) {
      return res.status(401).json({ message: "No token provided" });
    }

    const decodedToken = await getAuth().verifyIdToken(token);
    req.user = {
      uid: decodedToken.uid,
      email: decodedToken.email,
    };
    next();
  } catch (error) {
    console.error("Token verification error:", error);
    res.status(401).json({ message: "Invalid token" });
  }
};

// Apply middleware to all routes
router.use(verifyToken);

// Get all resumes for user
router.get("/", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resumes = await Resume.find({ userId: user._id })
      .sort({ updatedAt: -1 })
      .select("-versions");

    res.json(resumes);
  } catch (error) {
    console.error("Get resumes error:", error);
    res
      .status(500)
      .json({ message: "Failed to fetch resumes", error: error.message });
  }
});

// Get single resume
router.get("/:id", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resume = await Resume.findOne({
      _id: req.params.id,
      userId: user._id,
    });
    if (!resume) {
      return res.status(404).json({ message: "Resume not found" });
    }

    res.json(resume);
  } catch (error) {
    console.error("Get resume error:", error);
    res
      .status(500)
      .json({ message: "Failed to fetch resume", error: error.message });
  }
});

// Create resume
router.post("/", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resumeData = {
      ...req.body,
      userId: user._id,
    };

    const resume = await Resume.create(resumeData);
    res.status(201).json(resume);
  } catch (error) {
    console.error("Create resume error:", error);
    res
      .status(500)
      .json({ message: "Failed to create resume", error: error.message });
  }
});

// Update resume
router.put("/:id", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resume = await Resume.findOne({
      _id: req.params.id,
      userId: user._id,
    });
    if (!resume) {
      return res.status(404).json({ message: "Resume not found" });
    }

    // Save version before updating
    if (
      resume.versions.length === 0 ||
      JSON.stringify(resume.toObject()) !==
        JSON.stringify({ ...resume.toObject(), ...req.body })
    ) {
      resume.versions.push({
        data: resume.toObject(),
        createdAt: new Date(),
      });

      // Keep only last 10 versions
      if (resume.versions.length > 10) {
        resume.versions = resume.versions.slice(-10);
      }
    }

    Object.assign(resume, req.body);
    await resume.save();

    res.json(resume);
  } catch (error) {
    console.error("Update resume error:", error);
    res
      .status(500)
      .json({ message: "Failed to update resume", error: error.message });
  }
});

// Delete resume
router.delete("/:id", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resume = await Resume.findOneAndDelete({
      _id: req.params.id,
      userId: user._id,
    });
    if (!resume) {
      return res.status(404).json({ message: "Resume not found" });
    }

    res.json({ message: "Resume deleted successfully" });
  } catch (error) {
    console.error("Delete resume error:", error);
    res
      .status(500)
      .json({ message: "Failed to delete resume", error: error.message });
  }
});

// Upload PDF, parse it, and create resume automatically
router.post("/upload-pdf", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        message:
          "Gemini AI is not configured. Please set GEMINI_API_KEY in environment variables.",
      });
    }

    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Parse PDF
    const pdfBuffer = req.file.buffer;
    const pdfData = await pdfParse(pdfBuffer);
    const text = pdfData.text;

    // Send to Gemini for parsing using REST API
    const prompt = `Parse the following resume text and extract structured information. Return ONLY a valid JSON object with this exact structure (no markdown, no code blocks, just the JSON):

{
  "name": "string or null",
  "email": "string or null",
  "phone": "string or null",
  "summary": "string or null",
  "experience": [
    {
      "company": "string",
      "position": "string",
      "startDate": "string",
      "endDate": "string or null",
      "current": boolean,
      "bullets": ["string"]
    }
  ],
  "education": [
    {
      "institution": "string",
      "degree": "string",
      "field": "string or null",
      "startDate": "string",
      "endDate": "string or null",
      "current": boolean,
      "gpa": "string or null"
    }
  ],
  "skills": ["string"]
}

Resume text:
${text}`;

    const rawText = await callGeminiAPI(prompt);

    // Parse JSON response
    let parsedData;
    try {
      const jsonText = rawText
        .replace(/```json\n?/g, "")
        .replace(/```\n?/g, "")
        .trim();
      parsedData = JSON.parse(jsonText);
    } catch (parseError) {
      console.error("JSON parse error:", parseError);
      throw new Error("Failed to parse AI response");
    }

    // Map parsed data to resume format
    const resumeData = {
      userId: user._id,
      title: parsedData.name
        ? `${parsedData.name}'s Resume`
        : "Resume from PDF",
      template: req.body.template || "modern",
      theme: {
        primaryColor: req.body.primaryColor || "#3b82f6",
        font: req.body.font || "inter",
      },
      personalInfo: {
        name: parsedData.name || "",
        email: parsedData.email || "",
        phone: parsedData.phone || "",
        location: "",
        website: "",
        linkedin: "",
        github: "",
      },
      summary: parsedData.summary || "",
      experience: (parsedData.experience || []).map((exp) => ({
        company: exp.company || "",
        position: exp.position || "",
        startDate: exp.startDate || "",
        endDate: exp.endDate || null,
        current: exp.current || false,
        description: "",
        bullets: exp.bullets || [],
      })),
      education: (parsedData.education || []).map((edu) => ({
        institution: edu.institution || "",
        degree: edu.degree || "",
        field: edu.field || null,
        startDate: edu.startDate || "",
        endDate: edu.endDate || null,
        current: edu.current || false,
        gpa: edu.gpa || null,
      })),
      skills: parsedData.skills || [],
      sections: [],
    };

    // Create resume
    const resume = await Resume.create(resumeData);

    res.status(201).json({
      message: "Resume created successfully from PDF",
      resume,
      parsedData,
    });
  } catch (error) {
    console.error("Upload PDF error:", error);
    res.status(500).json({
      message: "Failed to process PDF and create resume",
      error: error.message,
    });
  }
});

// Upload user profile image (max 1MB)
router.post("/upload-image", imageUpload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No image uploaded" });
    }

    if (req.file.size > 1 * 1024 * 1024) {
      return res
        .status(400)
        .json({ message: "Image size must be less than 1MB" });
    }

    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Convert image to base64 for storage (or you can use a cloud storage service)
    const imageBase64 = req.file.buffer.toString("base64");
    const imageDataUrl = `data:${req.file.mimetype};base64,${imageBase64}`;

    // Update user photoURL
    user.photoURL = imageDataUrl;
    await user.save();

    res.json({
      message: "Image uploaded successfully",
      photoURL: imageDataUrl,
    });
  } catch (error) {
    console.error("Upload image error:", error);
    res
      .status(500)
      .json({ message: "Failed to upload image", error: error.message });
  }
});

// Download resume as JSON (for backup/export)
router.get("/:id/download", async (req, res) => {
  try {
    const user = await User.findOne({ firebaseUid: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resume = await Resume.findOne({
      _id: req.params.id,
      userId: user._id,
    });
    if (!resume) {
      return res.status(404).json({ message: "Resume not found" });
    }

    // Set headers for download
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="resume-${resume.title.replace(
        /[^a-z0-9]/gi,
        "_"
      )}.json"`
    );

    res.json(resume);
  } catch (error) {
    console.error("Download resume error:", error);
    res
      .status(500)
      .json({ message: "Failed to download resume", error: error.message });
  }
});

export default router;
