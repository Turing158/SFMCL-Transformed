// Report whether this desktop provides the OpenGL core profile Minecraft 1.21 requests.
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>
#include <stdio.h>

static void probe(const char *mode, const CGLPixelFormatAttribute *attributes) {
    CGLPixelFormatObj format = NULL;
    CGLContextObj context = NULL;
    GLint count = 0;
    CGLError error = CGLChoosePixelFormat(attributes, &format, &count);
    if (error == kCGLNoError && format && count) {
        error = CGLCreateContext(format, NULL, &context);
        if (error == kCGLNoError) error = CGLSetCurrentContext(context);
    }
    if (error == kCGLNoError && context && CGLGetCurrentContext() == context) {
        printf("%s: OpenGL %s; renderer %s\n", mode, glGetString(GL_VERSION), glGetString(GL_RENDERER));
        CGLSetCurrentContext(NULL);
    } else {
        printf("%s: no OpenGL 3.2 core context (formats=%d, error=%s)\n", mode, count, CGLErrorString(error));
    }
    if (context) CGLReleaseContext(context);
    if (format) CGLReleasePixelFormat(format);
}

int main(void) {
    const CGLPixelFormatAttribute attributes[] = {
        kCGLPFAAccelerated, kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_3_2_Core,
        kCGLPFAColorSize, (CGLPixelFormatAttribute)24, kCGLPFADoubleBuffer, 0
    };
    probe("accelerated renderer", attributes);
    probe("any renderer", attributes + 1);
    return 0;
}
