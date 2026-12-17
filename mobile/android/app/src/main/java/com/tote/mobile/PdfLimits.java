package com.tote.mobile;

/** Bound both the source and the single page held by either process. */
final class PdfLimits {
    static final int MAX_FILE = 32 * 1024 * 1024;
    static final int MAX_PAGES = 1000;
    static final int MAX_EDGE = 2048;
    static final int MAX_PIXELS = 2 * 1024 * 1024;

    static boolean valid(int page, int count, int width, int height) {
        return page >= 0 && page < count && count <= MAX_PAGES && width > 0 && height > 0 &&
            width <= MAX_EDGE && height <= MAX_EDGE && width * height <= MAX_PIXELS;
    }

    static int[] raster(int width, int height) {
        if (width <= 0 || height <= 0) throw new IllegalArgumentException();
        double scale = Math.min((double) MAX_EDGE / Math.max(width,height),
            Math.sqrt(MAX_PIXELS / ((double) width * height)));
        return new int[]{Math.max(1,(int)(width*scale)),Math.max(1,(int)(height*scale))};
    }
}
