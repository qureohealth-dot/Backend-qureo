const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const LabTest = require("../models/LabTest"); // make sure path is correct
const Provider = require("../models/Provider");
const labProviderAuth = require("../middleware/labProviderAuth");
const auth = require("../middleware/auth");
const { requireAdmin } = require("../middleware/adminAuth");

const QUREO_GENERAL_PROVIDER_NAME = "QUREO GENERAL DASHBOARD";

const resolveQureoGeneralProvider = async () => {
  const configuredId = process.env.QUREO_GENERAL_PROVIDER_ID;
  if (configuredId && mongoose.isValidObjectId(configuredId)) {
    const configuredProvider = await Provider.findById(configuredId);
    if (configuredProvider) return configuredProvider;
  }

  return Provider.findOne({
    name: { $regex: /^QUREO GENERAL DASHBOARD$/i },
  });
};

const requireQureoGeneralProvider = async (res) => {
  const provider = await resolveQureoGeneralProvider();
  if (!provider) {
    res.status(503).json({
      success: false,
      code: "QUREO_GENERAL_PROVIDER_NOT_FOUND",
      message: `The ${QUREO_GENERAL_PROVIDER_NAME} provider account is not configured.`,
    });
    return null;
  }
  return provider;
};

router.post("/admin/assign-all-to-qureo-general", auth, requireAdmin, async (req, res) => {
  try {
    const provider = await requireQureoGeneralProvider(res);
    if (!provider) return;

    const result = await LabTest.updateMany({}, {
      $set: { provider: provider._id, laboratory: provider.name },
    });

    return res.json({
      success: true,
      provider: { id: String(provider._id), name: provider.name },
      matchedCount: result.matchedCount ?? result.n ?? 0,
      modifiedCount: result.modifiedCount ?? result.nModified ?? 0,
    });
  } catch (error) {
    console.error("Lab catalog assignment error:", error);
    return res.status(500).json({ success: false, message: "Failed to assign lab tests to Qureo General Dashboard." });
  }
});

router.post("/admin", auth, requireAdmin, async (req, res) => {
  try {
    const { name, category, description, price, image, ratings, reviews, preparation, sampleType, estimatedTime } = req.body || {};
    const numericPrice = Number(price);
    if (!name?.trim() || !category?.trim() || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      return res.status(400).json({ success: false, message: "Name, category, and a valid price are required." });
    }

    const provider = await requireQureoGeneralProvider(res);
    if (!provider) return;

    const test = await LabTest.create({
      name: name.trim(),
      category: category.trim(),
      description,
      price: numericPrice,
      image,
      laboratory: provider.name,
      provider: provider._id,
      ratings: ratings || 0,
      reviews: Array.isArray(reviews) ? reviews : [],
      preparation,
      sampleType,
      estimatedTime,
    });

    return res.status(201).json({ success: true, test });
  } catch (error) {
    console.error("Admin lab test create error:", error);
    return res.status(500).json({ success: false, message: "Failed to create lab test." });
  }
});

router.delete("/admin/:id", auth, requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: "A valid lab test ID is required." });
    }

    const deletedTest = await LabTest.findByIdAndDelete(req.params.id);
    if (!deletedTest) return res.status(404).json({ success: false, message: "Lab test not found." });
    return res.json({ success: true, message: "Lab test deleted successfully." });
  } catch (error) {
    console.error("Admin lab test delete error:", error);
    return res.status(500).json({ success: false, message: "Failed to delete lab test." });
  }
});

// CREATE a new lab test
router.post("/", labProviderAuth, async (req, res) => {
  try {
    const {
      name,
      category,
      description,
      price,
      image,
      laboratory,
      ratings,
      reviews,
      preparation,
      sampleType,
      estimatedTime
    } = req.body;

    if (!name || !category || !price) {
      return res.status(400).json({ error: "Name, category, and price are required." });
    }

    const labTest = new LabTest({
      name,
      category,
      description,
      price,
      image,
      laboratory: req.labProvider.name,
      provider: req.labProvider._id,
      ratings: ratings || 0,
      reviews: reviews || [],
      preparation,
      sampleType,
      estimatedTime
    });

    const savedTest = await labTest.save();
    res.status(201).json({ success: true, test: savedTest });
  } catch (err) {
    console.error("LabTest create error:", err);
    res.status(500).json({ error: "Failed to create lab test", details: err.message });
  }
});

// List only the signed-in lab provider's products.
router.get("/mine", labProviderAuth, async (req, res) => {
  try {
    const tests = await LabTest.find({ provider: req.labProvider._id }).sort({ createdAt: -1 });
    res.json({ success: true, tests });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch provider lab tests" });
  }
});

// GET all lab tests
router.get("/", async (req, res) => {
  try {
    const tests = await LabTest.find().sort({ createdAt: -1 });
    res.json({ success: true, tests });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch lab tests" });
  }
});

// GET a single lab test by ObjectId; named routes such as /mine never match here.
router.get("/:id([0-9a-fA-F]{24})", async (req, res) => {
  try {
    const { id } = req.params;
    const test = await LabTest.findById(id).populate("reviews.user", "fullName name");
    if (!test) {
      return res.status(404).json({ error: "Lab test not found" });
    }
    res.json({ success: true, test });
  } catch (err) {
    console.error("LabTest fetch error:", err);
    res.status(500).json({ error: "Failed to fetch lab test", details: err.message });
  }
});

// POST a review/comment for a lab test
router.post("/:id/reviews", async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, userName, comment, rating } = req.body;

    const test = await LabTest.findById(id);
    if (!test) {
      return res.status(404).json({ error: "Lab test not found" });
    }

    const review = {
      user: userId || null,
      userName: userName || "Anonymous",
      comment: comment || "",
      rating: rating || 0,
      date: new Date(),
    };

    test.reviews.push(review);

    const totalRating = test.reviews.reduce((sum, r) => sum + (r.rating || 0), 0);
    test.ratings = test.reviews.length > 0 ? totalRating / test.reviews.length : 0;

    await test.save();
    const updatedTest = await LabTest.findById(id).populate("reviews.user", "fullName name");
    res.status(201).json({ success: true, test: updatedTest, review });
  } catch (err) {
    console.error("LabTest review error:", err);
    res.status(500).json({ error: "Failed to add review", details: err.message });
  }
});

// DELETE a lab test by ID
router.delete("/:id", labProviderAuth, async (req, res) => {
  try {
    const deletedTest = await LabTest.findOneAndDelete({
      _id: req.params.id,
      provider: req.labProvider._id,
    });
    if (!deletedTest) {
      return res.status(404).json({ error: "Lab test not found" });
    }
    res.json({ success: true, message: "Lab test deleted successfully" });
  } catch (err) {
    console.error("LabTest delete error:", err);
    res.status(500).json({ error: "Failed to delete lab test", details: err.message });
  }
});

module.exports = router;
