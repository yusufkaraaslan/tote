package com.tote.mobile;

import static org.junit.Assert.*;
import org.junit.Test;

public class PdfLimitsTest {
    @Test public void boundedRasterForAllPageShapes() {
        for (int w : new int[]{1,600,1024,1000000,Integer.MAX_VALUE})
            for (int h : new int[]{1,800,2048,1000000,Integer.MAX_VALUE}) {
                int[] size = PdfLimits.raster(w,h);
                assertTrue(PdfLimits.valid(0,1,size[0],size[1]));
            }
        assertThrows(IllegalArgumentException.class,()->PdfLimits.raster(-1,64));
    }
    @Test public void rejectsInvalidPageAndPixelCounts() {
        assertFalse(PdfLimits.valid(0,0,1,1));
        assertFalse(PdfLimits.valid(0,1001,1,1));
        assertFalse(PdfLimits.valid(1,1,1,1));
        assertFalse(PdfLimits.valid(-1,1,1,1));
        assertFalse(PdfLimits.valid(0,1,2048,2048));
        assertFalse(PdfLimits.valid(0,1,Integer.MAX_VALUE,12));
        assertTrue(PdfLimits.valid(999,1000,1024,2048));
    }
}
