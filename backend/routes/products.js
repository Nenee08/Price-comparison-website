const express = require('express');
const router = express.Router();
const Product = require('../models/Product');
const Price = require('../models/Price');
const Store = require('../models/Store');

// @route   GET /api/products
// @desc    Get all products with optional filtering
// @access  Public
router.get('/', async (req, res) => {
  try {
    const { category, brand, page = 1, limit = 20, trending, new: isNew } = req.query;

    const filter = {};
    if (category) filter.category = category;
    if (brand) filter.brand = brand;
    if (trending) filter.trending = true;
    if (isNew) filter.new = true;

    const products = await Product.find(filter)
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Product.countDocuments(filter);

    res.json({
      success: true,
      data: products,
      pagination: {
        total,
        pages: Math.ceil(total / limit),
        currentPage: page
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   GET /api/products/search
// @desc    Search products by name, brand, or category
// @access  Public
router.get('/search', async (req, res) => {
  try {
    const { q, category, brand, minPrice, maxPrice, store } = req.query;

    if (!q) {
      return res.status(400).json({ success: false, message: 'Search query required' });
    }

    // Text search on products
    let productFilter = {
      $text: { $search: q }
    };

    if (category) productFilter.category = category;
    if (brand) productFilter.brand = brand;

    const products = await Product.find(productFilter).limit(50);

    if (!products.length) {
      return res.json({
        success: true,
        data: [],
        message: 'No products found'
      });
    }

    // Get prices for products
    let priceFilter = {
      productId: { $in: products.map(p => p._id) }
    };

    if (store) priceFilter.storeId = store;

    const prices = await Price.find(priceFilter)
      .populate('storeId')
      .populate('productId');

    // Apply price range filter
    let filteredPrices = prices;
    if (minPrice || maxPrice) {
      filteredPrices = prices.filter(p => {
        if (minPrice && p.price < minPrice) return false;
        if (maxPrice && p.price > maxPrice) return false;
        return true;
      });
    }

    // Group by product and find lowest price
    const results = {};
    filteredPrices.forEach(price => {
      const productId = price.productId._id.toString();
      if (!results[productId]) {
        results[productId] = {
          product: price.productId,
          prices: []
        };
      }
      results[productId].prices.push({
        store: price.storeId,
        price: price.price,
        originalPrice: price.originalPrice,
        discount: price.discountPercentage,
        availability: price.availability
      });
    });

    // Find lowest price for each product
    Object.keys(results).forEach(productId => {
      results[productId].prices.sort((a, b) => a.price - b.price);
      results[productId].lowestPrice = results[productId].prices[0];
    });

    res.json({
      success: true,
      data: Object.values(results),
      count: Object.keys(results).length
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   GET /api/products/:id
// @desc    Get product details with prices from all stores
// @access  Public
router.get('/:id', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    // Get all prices for this product from all stores
    const prices = await Price.find({ productId: req.params.id })
      .populate('storeId')
      .sort({ price: 1 });

    // Mark lowest price
    if (prices.length > 0) {
      prices[0].lowestPrice = true;
    }

    res.json({
      success: true,
      data: {
        product,
        prices,
        summary: {
          lowestPrice: prices.length > 0 ? prices[0].price : null,
          highestPrice: prices.length > 0 ? prices[prices.length - 1].price : null,
          averagePrice: prices.length > 0 
            ? (prices.reduce((sum, p) => sum + p.price, 0) / prices.length).toFixed(2)
            : null,
          availableIn: prices.filter(p => p.availability).length
        }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   GET /api/products/category/:category
// @desc    Get products by category
// @access  Public
router.get('/category/:category', async (req, res) => {
  try {
    const { category } = req.params;
    const { page = 1, limit = 20 } = req.query;

    const products = await Product.find({ category })
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Product.countDocuments({ category });

    res.json({
      success: true,
      data: products,
      pagination: {
        total,
        pages: Math.ceil(total / limit),
        currentPage: page
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   GET /api/products/featured/all
// @desc    Get trending/featured products
// @access  Public
router.get('/featured/all', async (req, res) => {
  try {
    const products = await Product.find({ $or: [{ trending: true }, { new: true }] })
      .limit(20);

    // Get prices for these products
    const productIds = products.map(p => p._id);
    const prices = await Price.find({ productId: { $in: productIds } })
      .populate('storeId');

    const result = products.map(product => {
      const productPrices = prices.filter(p => p.productId.toString() === product._id.toString());
      const sortedPrices = productPrices.sort((a, b) => a.price - b.price);

      return {
        product,
        lowestPrice: sortedPrices.length > 0 ? sortedPrices[0].price : null,
        lowestPriceStore: sortedPrices.length > 0 ? sortedPrices[0].storeId : null,
        priceCount: sortedPrices.length
      };
    });

    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   POST /api/products/compare
// @desc    Compare multiple products across stores
// @access  Public
router.post('/compare', async (req, res) => {
  try {
    const { productIds, storeIds } = req.body;

    if (!productIds || !Array.isArray(productIds) || productIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Product IDs required' });
    }

    let priceFilter = {
      productId: { $in: productIds }
    };

    if (storeIds && Array.isArray(storeIds) && storeIds.length > 0) {
      priceFilter.storeId = { $in: storeIds };
    }

    const prices = await Price.find(priceFilter)
      .populate('storeId')
      .populate('productId');

    const comparison = {};
    prices.forEach(price => {
      const productId = price.productId._id.toString();
      const storeId = price.storeId._id.toString();

      if (!comparison[productId]) {
        comparison[productId] = {
          product: price.productId,
          stores: {}
        };
      }

      comparison[productId].stores[storeId] = {
        store: price.storeId,
        price: price.price,
        originalPrice: price.originalPrice,
        discount: price.discountPercentage,
        availability: price.availability
      };
    });

    // Calculate totals for comparison
    const totals = {};
    Object.keys(comparison).forEach(productId => {
      const stores = comparison[productId].stores;
      Object.keys(stores).forEach(storeId => {
        if (!totals[storeId]) {
          totals[storeId] = { storeName: stores[storeId].store.name, total: 0 };
        }
        totals[storeId].total += stores[storeId].price;
      });
    });

    res.json({
      success: true,
      data: {
        comparison,
        storeTotals: totals,
        bestDeal: Object.keys(totals).sort((a, b) => totals[a].total - totals[b].total)[0]
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// @route   GET /api/products/deals/best
// @desc    Get best deals by category
// @access  Public
router.get('/deals/best', async (req, res) => {
  try {
    const { category } = req.query;
    let filter = {};

    if (category) filter.category = category;

    const products = await Product.find(filter);
    const productIds = products.map(p => p._id);

    const prices = await Price.find({ productId: { $in: productIds } })
      .populate('storeId')
      .sort({ discountPercentage: -1 })
      .limit(50);

    // Group by product and get best deal
    const deals = {};
    prices.forEach(price => {
      const productId = price.productId._id.toString();
      if (!deals[productId]) {
        deals[productId] = {
          product: price.productId,
          bestPrice: price,
          store: price.storeId
        };
      } else if (price.discountPercentage > deals[productId].bestPrice.discountPercentage) {
        deals[productId] = {
          product: price.productId,
          bestPrice: price,
          store: price.storeId
        };
      }
    });

    res.json({
      success: true,
      data: Object.values(deals).sort((a, b) => b.bestPrice.discountPercentage - a.bestPrice.discountPercentage)
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
